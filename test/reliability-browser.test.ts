// The five reliability failures found in the OS audit, exercised through the built UI. Everything lives in a
// throwaway profile/config/Library; Hermes is a local stand-in. No real agent or production data is contacted.
import { before, after, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const found = findChrome(), skip = "bin" in found ? false : found.why;
if (skip && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(skip);
const root = resolve(process.env.BWOS_RELIABILITY_BASE || join(import.meta.dirname, ".."));
let box: Box, srv: ChildProcess, fake: Server, chrome: Browser, dist: string;
const pages = new Set<Page>();
const q = JSON.stringify;
const button = (text: string) => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${q(text)})`;
const composer = `document.querySelector('.composer-box textarea')`;
const jot = `document.querySelector('textarea[aria-label="Jot"]')`;
const title = `document.querySelector('.p-name[aria-label="Title"]')`;
// an area that shares its sidebar button: the button, then its tab at the top of the page
const GROUP: Record<string, string> = { Library: "Files", Jot: "Notes" };
const nav = async (p: Page, name: string) => {
  await p.click(`document.querySelector('.activity [aria-label=${q(GROUP[name] ?? name)}]')`);
  if (!GROUP[name]) return;
  const tab = `[...document.querySelectorAll(".area-tabs button")].find((b) => b.textContent.trim() === ${q(name)})`;
  await p.waitFor(tab, `the ${name} tab`);
  if (!(await p.eval(`${tab}.classList.contains("on")`))) await p.click(tab);
};
/** Demo mode comes on from Search; once it's on, its button in the title bar turns it off. */
const demo = async (p: Page, on: boolean) => {
  if (!on) { await p.click(`document.querySelector(".demo-toggle.on")`, "demo mode off"); return p.waitFor(`!document.querySelector(".app.demo")`, "out of demo mode"); }
  await p.click(`document.querySelector(".search-trigger")`, "Search");
  await p.waitFor(`document.querySelector(".palette-field")`, "Search");
  await p.fill(`document.querySelector(".palette-field")`, "demo mode", "Search");
  await p.click(`[...document.querySelectorAll(".palette-item")].find((x) => /Turn demo mode on/.test(x.textContent))`, "demo mode on");
  await p.waitFor(`document.querySelector(".app.demo")`, "demo mode");
};
const json = async (url: string, init?: RequestInit) => {
  const r = await fetch(`${box.base}${url}`, { ...init, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", ...init?.headers } });
  assert.equal(r.ok, true, `${r.status} ${url}`); return r.json();
};

before(async () => {
  if (skip) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-reliability-dist-"));
  const { build } = await import("vite");
  await build({ root, configFile: join(root, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  fake = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost"), send = (data: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    if (url.pathname.endsWith("/api/sessions")) return send({ sessions: ["one", "two"].map((id) => ({ id, title: `Test conversation ${id}`, source: "api_server", started_at: Date.now() / 1000, message_count: 2 })) });
    if (url.pathname.endsWith("/messages")) return send({ messages: [{ role: "user", content: "Synthetic question" }, { role: "assistant", content: "Synthetic answer from history" }] });
    if (url.pathname.includes("/api/model/options")) return send({ providers: [] });
    if (url.pathname.includes("/chat/stream")) return send({ error: { message: "No real agent connected" } }, 503);
    send({});
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  box = await sandbox();
  const home = join(box.dir, "home"); mkdirSync(home);
  writeFileSync(join(box.library, "Inbox", "Bruce", "existing.txt"), "A file that must not disappear");
  configure(box, (c) => {
    c.instance = { product: "Reliability test OS", owner: "Test Owner", brand: "Test", pronoun: "they" };
    c.hermes = { api: `http://127.0.0.1:${(fake.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }] };
    c.features = { studio: false, motion: false, voice: false, songs: false, video: false, googleImages: false, usage: false, terminal: false, family: false, calendar: false };
    c.jot = { remind: { via: "off" } };
  });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "fixture-only", HERMES_KEY_APOLLO: "fixture-only" });
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  for (const p of pages) await p.close();
  await chrome?.close();
  if (srv) await stop(srv);
  if (fake) await new Promise<void>((r) => fake.close(() => r()));
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

afterEach(async () => { for (const p of pages) { await p.close(); pages.delete(p); } });

async function tab(link: string, init = "") {
  const p = await chrome.newPage(); pages.add(p);
  await p.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await p.init(`if (!sessionStorage.getItem('test-started')) { localStorage.clear(); sessionStorage.clear(); sessionStorage.setItem('test-started','1'); ${init} }`);
  await p.init(`window.faults = {}; window.calls = []; const realFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' ? input : input.url || String(input), location.href);
      const method = init.method || 'GET'; window.calls.push({path: url.pathname, method, name: url.searchParams.get('name')});
      const fail = () => new Response(JSON.stringify({error:'Test service unavailable'}), {status:503, headers:{'content-type':'application/json'}});
      if (window.faults.holdJot && method === 'POST' && url.pathname === '/os/api/jot') { window.jotWaiting = true; await new Promise(r => window.releaseJot = r); }
      if (window.faults.holdSave && method === 'PUT' && /^\\/os\\/api\\/content\\/[^/]+$/.test(url.pathname)) { window.saveWaiting = true; await new Promise(r => window.releaseSave = r); }
      if (window.faults.save && method === 'PUT' && /^\\/os\\/api\\/content\\/[^/]+$/.test(url.pathname)) return fail();
      if (window.faults.history && url.pathname.endsWith('/messages')) return fail();
      if (window.faults.library && url.pathname === '/os/api/library/list') return fail();
      if (url.pathname === '/os/api/library/upload') {
        if (window.faults.holdUpload) { window.uploadWaiting = true; await new Promise(r => window.releaseUpload = r); }
        if (window.faults.upload === url.searchParams.get('name')) return fail();
      }
      const result = await realFetch(input, init); if (url.pathname === '/os/api/library/upload') window.uploadFinished = (window.uploadFinished || 0) + 1; return result;
    };`);
  await p.goto(`${box.base}/?${link}`);
  await p.waitFor(`document.querySelector('.app .activity')`, "the OS");
  return p;
}
async function close(p: Page) { assert.deepEqual(p.errors, [], "uncaught browser errors"); await p.close(); pages.delete(p); }
async function switchAgent(p: Page, name: string) {
  // (with a new chat on screen, an agent's face in Crew's bar makes it a new chat with them)
  const button = `[...document.querySelectorAll('.crew-face-pick')].find((b) => b.getAttribute("aria-label").startsWith(${q(`Only ${name}'s chats`)}))`;
  await p.waitFor(button, `${name} in Crew`);
  await p.click(button);
  await p.waitFor(`${composer}?.placeholder.startsWith(${q(`Message ${name}`)})`, `${name}'s composer`);
}
async function attach(p: Page, names: string[]) {
  await p.eval(`(() => { const input = document.querySelector('.composer-box input[type=file]') || document.querySelector('input[type=file]');
    const dt = new DataTransfer(); ${q(names)}.forEach(n => dt.items.add(new File(['synthetic file'], n, {type:'text/plain'})));
    input.files = dt.files; input.dispatchEvent(new Event('change', {bubbles:true})); })()`);
}

test("Jot keeps an unsaved draft across navigation and reload, and clears it after Save", { skip }, async () => {
  const p = await tab("jot=all");
  await p.waitFor(jot, "Jot input"); await p.fill(jot, "Keep this unsaved thought");
  await nav(p, "Library"); await nav(p, "Jot");
  await p.waitValue(`${jot}?.value`, "Keep this unsaved thought", "draft after navigation");
  await p.goto(`${box.base}/?jot=all`);
  await p.waitValue(`${jot}?.value`, "Keep this unsaved thought", "draft after reload");
  await p.click(`document.querySelector('.jot-box .btn.primary')`);
  await p.waitValue(`${jot}?.value`, "", "draft cleared after acknowledged Save");
  await p.goto(`${box.base}/?jot=all`); await p.waitValue(`${jot}?.value`, "", "saved draft stays cleared");
  await close(p);
});

test("Crew drafts stay with their agent and conversation, including after reload", { skip }, async () => {
  const p = await tab("crew=chat&profile=default");
  await p.waitFor(composer, "Crew composer"); await p.fill(composer, "Mira only");
  // a new chat nobody has sent yet has one set of words: whoever it's turned to next, they go along (src/views/crew/index.tsx)
  await switchAgent(p, "Apollo"); await p.waitValue(`${composer}.value`, "Mira only", "the new chat's words went along to Apollo");
  await p.fill(composer, "For whoever gets it"); await switchAgent(p, "Mira");
  await p.waitValue(`${composer}.value`, "For whoever gets it", "and back to Mira, as they read now");
  await p.waitFor(`document.querySelector('.crew-list button.chat-row[title^="Test conversation one"]')`, "conversation list");
  await p.click(`document.querySelector('.crew-list button.chat-row[title^="Test conversation one"]')`);
  await p.waitValue(`${composer}.value`, "", "existing chat has its own draft"); await p.fill(composer, "Conversation one only");
  await p.click(`document.querySelector('.crew-list button.chat-row[title^="Test conversation two"]')`);
  await p.waitValue(`${composer}.value`, "", "second chat's draft");
  await p.waitFor(`document.querySelector('.crew-list button.chat-row[title^="Test conversation one"]')`, "conversation list");
  await p.click(`document.querySelector('.crew-list button.chat-row[title^="Test conversation one"]')`);
  await p.waitValue(`${composer}.value`, "Conversation one only", "first chat restored");
  await p.goto(`${box.base}/?crew=chat&profile=default&session=one`);
  await p.waitValue(`${composer}.value`, "Conversation one only", "chat draft after reload");
  await close(p);
});

test("Content retains a failed autosave through navigation and reload, then Retry saves it", { skip }, async () => {
  const project = await json("/os/api/content", { method: "POST", body: JSON.stringify({ title: "Original title", folder: { mode: "create", rootId: "yt" } }) });
  const id = project.id;
  assert.ok(id);
  const layout = { view: "content", active: `project:${id}`, tabs: [{ id: `project:${id}`, kind: "project", view: "content", title: "Test project", payload: { id } }], contentMode: "youtube" };
  const p = await tab("", `localStorage.setItem('bwos.layout.v1', ${q(JSON.stringify(layout))});`);
  await p.waitFor(title, "project title");
  await p.eval(`window.faults.save = true`); await p.fill(title, "Keep the edited title");
  await p.waitFor(`window.calls.some(c => c.method === 'PUT' && c.path === '/os/api/content/${id}')`, "failed autosave attempted");
  await nav(p, "Library");
  await p.click(`document.querySelector('.search-trigger')`);
  await p.click(`[...document.querySelectorAll('.palette-item')].find(b => b.textContent.includes('Test project'))`);
  await p.waitValue(`${title}?.value`, "Keep the edited title", "failed edit retained on return");
  await p.goto(`${box.base}/`); await p.waitValue(`${title}?.value`, "Keep the edited title", "failed edit retained on reload");
  await p.click(button("Try again"));
  await p.waitFor(`!document.querySelector('.p-head [role=alert]') && !document.querySelector('.p-head [role=status]')`, "save acknowledged");
  assert.equal((await json(`/os/api/content/${id}`)).project.title, "Keep the edited title");
  await close(p);
});

test("A failed history read shows Retry and never pretends the conversation is empty", { skip }, async () => {
  const p = await tab("crew=chat&profile=default&session=one");
  await p.waitFor(`document.body.textContent.includes('Synthetic answer from history')`, "known history");
  // the conversation list is a request of its own, apart from the history: wait for it (on Mira it came after the history)
  await p.waitFor(`document.querySelector('.crew-list button.chat-row[title^="Test conversation two"]')`, "conversation list");
  await p.eval(`window.faults.history = true`);
  await p.click(`document.querySelector('.crew-list button.chat-row[title^="Test conversation two"]')`);
  await p.waitFor(`document.querySelector('.editor [role=alert]')?.textContent.includes("Couldn't load this chat")`, "history error");
  assert.equal(await p.eval(`!!document.querySelector('.crew-need')`), false);
  await p.eval(`window.faults.history = false`); await p.click(button("Try again"));
  await p.waitFor(`document.body.textContent.includes('Synthetic answer from history')`, "history recovered");
  await close(p);
});

test("Library distinguishes unavailable data from empty, retains a stale list and retries", { skip }, async () => {
  const p = await tab("jot=all"); await p.eval(`window.faults.library = true`); await nav(p, "Library");
  await p.waitFor(`document.querySelector('.editor [role=alert]')?.textContent.includes("Couldn't open the Library.")`, "Library error");
  assert.equal(await p.eval(`document.querySelector('.editor')?.textContent.includes('Empty folder')`), false);
  await p.eval(`window.faults.library = false`); await p.click(`[...document.querySelectorAll(".editor [role=alert] button")].find(b => b.textContent.trim() === "Try again")`);
  await p.waitFor(`document.querySelector('.tile[title="existing.txt"]')`, "file after Retry");
  await p.eval(`window.faults.library = true`); await p.click(`document.querySelector('.side button[title="Refresh"]')`);
  await p.waitFor(`document.querySelector('.editor [role=alert]')?.textContent.includes("Couldn't refresh the Library, so this is the last list it had.")`, "stale list labeled");
  assert.equal(await p.eval(`!!document.querySelector('.tile[title="existing.txt"]')`), true);
  await close(p);
});

test("A partial upload keeps the successful attachment, retries only the failure, and stays with its agent", { skip }, async () => {
  const p = await tab("crew=chat&profile=default"); await p.waitFor(composer, "composer");
  await p.eval(`window.faults.upload = 'second.txt'`); await attach(p, ["first.txt", "second.txt"]);
  await p.waitFor(`document.querySelector('.composer-box .refs')?.textContent.includes('Test service unavailable')`, "second upload failed");
  assert.equal(await p.eval(`document.querySelector('.composer-box .refs')?.textContent.includes('first.txt')`), true);
  await switchAgent(p, "Apollo"); assert.equal(await p.eval(`!!document.querySelector('.composer-box .refs')`), false);
  await switchAgent(p, "Mira"); await p.eval(`window.faults.upload = ''`);
  await p.click(`document.querySelector('.composer-box .refs button[title="Try second.txt again"]')`);
  await p.waitFor(`document.querySelectorAll('.composer-box .refs .chip').length === 2 && !document.querySelector('.composer-box .refs')?.textContent.includes('uploading') && !document.querySelector('.composer-box .refs button[title="Try second.txt again"]')`, "both attachments ready");
  assert.equal(await p.eval(`window.calls.filter(c => c.path === '/os/api/library/upload' && c.name === 'first.txt').length`), 1, "success is not re-uploaded");
  assert.equal(await p.eval(`window.calls.filter(c => c.path === '/os/api/library/upload' && c.name === 'second.txt').length`), 2);
  await p.goto(`${box.base}/?crew=chat&profile=default`);
  await p.waitFor(`document.querySelectorAll('.composer-box .refs .chip').length === 2`, "ready attachments survive reload");
  await close(p);
});

test("An upload finishing after switching agents updates only its original composer", { skip }, async () => {
  const p = await tab("crew=chat&profile=default"); await p.waitFor(composer, "composer");
  await p.eval(`window.faults.holdUpload = true`); await attach(p, ["slow.txt"]);
  await p.waitFor(`window.uploadWaiting`, "upload waiting"); await switchAgent(p, "Apollo");
  await p.eval(`window.faults.holdUpload = false; window.releaseUpload()`);
  await p.waitFor(`window.uploadFinished === 1`, "upload completed");
  assert.equal(await p.eval(`!!document.querySelector('.composer-box .refs')`), false);
  await switchAgent(p, "Mira");
  await p.waitFor(`document.querySelector('.composer-box .refs')?.textContent.includes('slow.txt') && !document.querySelector('.composer-box .refs')?.textContent.includes('uploading')`, "upload saved to Mira's draft");
  await close(p);
});


test("Jot's real draft stays hidden in demo and returns afterward", { skip }, async () => {
  const p = await tab("jot=all"); await p.waitFor(jot, "Jot input");
  await p.fill(jot, "Private real draft"); await demo(p, true); await nav(p, "Jot");
  await p.waitFor(`document.querySelector('.editor')?.textContent.includes('Hidden in demo mode')`, "Jot hidden");
  assert.equal(await p.eval(`document.body.textContent.includes('Private real draft')`), false);
  await demo(p, false); await nav(p, "Jot");
  await p.waitValue(`${jot}?.value`, "Private real draft", "real draft restored");
  await close(p);
});

test("Crew keeps real and demo drafts separate", { skip }, async () => {
  const p = await tab("crew=chat&profile=default"); await p.waitFor(composer, "composer");
  await p.fill(composer, "Private real message"); await demo(p, true);
  await p.waitValue(`${composer}?.value`, "", "real message hidden in demo");
  await p.fill(composer, "Demo message"); await demo(p, false);
  await p.waitValue(`${composer}?.value`, "Private real message", "real message restored");
  await demo(p, true);
  await p.waitValue(`${composer}?.value`, "Demo message", "demo message restored separately");
  await close(p);
});


test("Editing during an in-flight autosave preserves the newer edit", { skip }, async () => {
  const project = await json("/os/api/content", { method: "POST", body: JSON.stringify({ title: "Before slow save" }) });
  const id = project.id;
  const layout = { view: "content", active: `project:${id}`, tabs: [{ id: `project:${id}`, kind: "project", view: "content", title: "Slow project", payload: { id } }], contentMode: "youtube" };
  const p = await tab("", `localStorage.setItem('bwos.layout.v1', ${q(JSON.stringify(layout))});`);
  await p.waitFor(title, "project title"); await p.eval(`window.faults.holdSave = true`);
  await p.fill(title, "First change"); await p.waitFor(`window.saveWaiting`, "save in flight");
  await p.fill(title, "Newer change");
  await p.eval(`window.faults.holdSave = false; window.releaseSave()`);
  await p.waitFor(`window.calls.filter(c => c.method === 'PUT' && c.path === '/os/api/content/${id}').length === 2`, "second save");
  await p.waitFor(`!document.querySelector('.p-head [role=status]')`, "all edits acknowledged");
  await p.waitValue(`${title}.value`, "Newer change", "newer edit stays on screen");
  assert.equal((await json(`/os/api/content/${id}`)).project.title, "Newer change");
  await close(p);
});


test("Returning to Jot during Save cannot submit the same draft twice or erase newer words", { skip }, async () => {
  const p = await tab("jot=all"); await p.waitFor(jot, "Jot input");
  await p.fill(jot, "Save the first thought"); await p.eval(`window.faults.holdJot = true`);
  await p.click(`document.querySelector('.jot-box .btn.primary')`); await p.waitFor(`window.jotWaiting`, "Jot save waiting");
  await nav(p, "Library"); await nav(p, "Jot"); await p.waitFor(jot, "Jot restored");
  assert.equal(await p.eval(`document.querySelector('.jot-box .btn.primary').disabled`), true);
  await p.fill(jot, "Keep the next thought"); await p.eval(`window.faults.holdJot = false; window.releaseJot()`);
  await p.waitFor(`!document.querySelector('.jot-box .btn.primary').disabled`, "save completed");
  await p.waitValue(`${jot}.value`, "Keep the next thought", "newer words retained");
  assert.equal(await p.eval(`window.calls.filter(c => c.method === 'POST' && c.path === '/os/api/jot').length`), 1);
  await close(p);
});
