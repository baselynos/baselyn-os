// Chat autocomplete in the Crew message box (src/components/GhostText.tsx; Settings → Features → Chat autocomplete), in
// a real headless Chrome against a throwaway OS: in demo mode the grey words come from demo mode's own made-up ones (no
// network), Tab and → take them, Esc and other typing drop them, another chat leaves none behind, a phone gets none.
// Out of demo mode, against a stand-in model in this process:
//  - switched off in Settings, not a keystroke reaches it; switched on, the box's text does, after the pause, and its
//    words show grey;
//  - a slow model: every way the box moves on (more typing, Esc before anything shows, the cursor moving, a selection,
//    leaving the box, another chat holding the very same draft, Enter, the Send button, a new chat's first message)
//    stops the page's request and the OS's request to the model, and the model's words never show late;
//  - an input method composing, and a paste, stop what's on its way and ask nothing; Enter while composing never sends;
//  - switched off from somewhere else while the box is open (and while the model is thinking): the open box stops at
//    once and asks nothing more;
//  - grey words where the typed text ends on a second line, in a narrow window: none when they'd wrap the word they finish
//    (shown once the window is wide enough), none when the box scrolls, and the layer follows the box when attachment
//    chips push it down; a screen reader is told what's suggested.
// BWOS_SHOTS=<dir> keeps pictures of the grey words in the dark and the light theme, and on a second line.
import { after, afterEach, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";
import { demoSuggestion } from "../src/lib/chat-complete.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Wait in this process until `fn` says yes. */
async function until(fn: () => unknown, what: string, ms = 5_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (fn()) return;
  throw new Error(`Waited ${ms / 1000} s for ${what}`);
}

let dist = "", chrome: Browser | null = null, hermes: ReturnType<typeof fakeHermes>, model: Server, box: Box, srv: ChildProcess;
// the stand-in model: what reached it, which of those the OS let go of before it answered, how long it thinks, and what
// it says (by default the same words; a slow test makes every answer its own, by the request's number)
const asked: string[] = [];
const cut: number[] = [];
const SLOW = 1_500;
const WORDS = ["apples", "bridges", "candles", "dolphins", "engines", "forests", "gardens", "harbors", "islands", "jackets",
  "kettles", "lanterns", "meadows", "notebooks", "orchards", "pebbles", "quilts", "rivers", "saddles", "tunnels"];
const PLAIN = () => "the backups and tell me";
const NUMBERED = (_prompt: string, n: number) => `the ${WORDS[n % WORDS.length]} and tell me`;
let delay = 0, answer: (prompt: string, n: number) => string = PLAIN;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-ghost-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true }); // the crew's portraits, as the real build has them
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const home = join(box.dir, "home");
  hermes = fakeHermes(join(home, ".hermes"));
  for (const [id, title, asks, says] of [["morning-chat", "Morning check", "Morning. Anything I should know?", "Two backups ran clean. The overnight review has one item for you."],
    ["evening-chat", "Evening check", "Anything left for tonight?", "Nothing that can't wait for the morning."]]) {
    hermes.session(id, "api_server", title);
    hermes.say(id, "user", asks, now() - 3600);
    hermes.say(id, "assistant", says, now() - 3595);
  }
  model = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const prompt = String(JSON.parse(raw || "{}").prompt ?? "");
    const n = asked.push(prompt) - 1;
    let gone = false;
    res.on("close", () => { if (!res.writableFinished) gone = true; });
    if (delay) await new Promise<void>((r) => { const t = setTimeout(r, delay); res.on("close", () => { clearTimeout(t); r(); }); });
    if (gone) { cut.push(n); return; }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ response: answer(prompt, n) }));
  });
  await new Promise<void>((r) => model.listen(0, "127.0.0.1", () => r()));
  const api = await hermes.listen();
  configure(box, (c) => {
    c.hermes = { api, profiles: [{ id: "default", name: "Mira" }] };
    c.crew = { complete: { url: `http://127.0.0.1:${(model.address() as any).port}`, model: "stand-in", kind: "ollama", timeoutMs: 3000 } };
  });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  assert.equal((await client(box).put("/os/api/features", { chatComplete: true })).status, 200);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  model?.closeAllConnections?.(); model?.close();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

beforeEach(() => { delay = 0; answer = PLAIN; });
const opened = new Set<Page>();
afterEach(async () => {
  for (const p of opened) await p.close().catch(() => {});
  opened.clear();
});

const BOX = `document.querySelector(".crew-composer textarea")`;
const GHOST = `document.querySelector(".crew-ghost:not([hidden]) .crew-ghost-text")`;
const ghostText = `(${GHOST})?.textContent ?? ""`;

// every request the page makes for grey words (its text, whether the page stopped it, what came back), and every grey
// words the page ever drew: so a test can tell a request was stopped, and that nothing showed late
const WATCH = `(() => {
  const calls = (window.__complete = []), seen = (window.__seen = []), f = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    const p = f(input, init);
    if (!url.includes("/os/api/crew/complete")) return p;
    const rec = { text: null, aborted: false, done: false, said: null };
    try { rec.text = JSON.parse(init.body).text; } catch {}
    calls.push(rec);
    init?.signal?.addEventListener("abort", () => { rec.aborted = true; });
    p.then((r) => r.clone().json().then((j) => { rec.said = j; rec.done = true; }, () => { rec.done = true; }), () => { rec.done = true; });
    return p;
  };
  const OrigES = window.EventSource, esList = (window.__es = []);
  window.__dropFeatures = false;
  window.EventSource = function(...args) {
    const es = new OrigES(...args);
    const origAdd = es.addEventListener.bind(es);
    es.addEventListener = (type, fn, opts) => {
      if (type === "features") return origAdd(type, (e) => { if (!window.__dropFeatures) fn(e); }, opts);
      return origAdd(type, fn, opts);
    };
    esList.push(es);
    return es;
  };
  window.EventSource.prototype = OrigES.prototype;
  Object.assign(window.EventSource, { CONNECTING: OrigES.CONNECTING, OPEN: OrigES.OPEN, CLOSED: OrigES.CLOSED });
  const look = () => { const t = document.querySelector(".crew-ghost:not([hidden]) .crew-ghost-text")?.textContent ?? ""; if (t && seen.at(-1) !== t) seen.push(t); };
  new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
})()`;

async function open(to: string, o: { theme?: "dark" | "light"; size?: { width: number; height: number }; phone?: boolean; ready?: string } = {}) {
  const page = await chrome!.newPage(o.size ?? { width: 1280, height: 860 }, { mobile: !!o.phone });
  opened.add(page);
  if (o.phone) await page.touchOnly();
  await page.init(`try { const k = "bwos.prefs.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.theme = ${JSON.stringify(o.theme ?? "dark")}; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  // demo mode is remembered with the open tabs (bwos.layout.v1, shared by every tab of this browser): a page that isn't
  // a demo one starts without it, and with every request for grey words watched
  if (!/[?&]demo\b/.test(to)) {
    await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`);
    await page.init(WATCH);
  }
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/${to}`);
  await page.waitFor(o.ready ?? BOX, o.ready ?? "the chat's message box", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}
/** Into the box with the mouse, then the text as an input method types it (real input events). */
async function typeIn(page: Page, text: string) {
  await page.mouse(BOX, "the message box");
  await page.eval(`(() => { const el = ${BOX}; el.setSelectionRange(el.value.length, el.value.length); })()`);
  await page.type(text);
}
const value = (page: Page) => page.eval<string>(`${BOX}.value`);
const DEMO_CHAT = "?demo&crew=chat&profile=default&session=demo-mira-1";

test("demo mode: grey words after a pause, drawn over the box in its own font and the skin's quiet colour; Tab takes them", { skip: SKIP }, async () => {
  const page = await open(DEMO_CHAT);
  await typeIn(page, "Can you check the");
  const want = demoSuggestion("Can you check the");
  assert.ok(want.startsWith(" "), "demo mode has made-up words for this");
  await page.waitValue(ghostText, want, "the grey words", 5_000);
  const look = await page.eval<any>(`(() => {
    const el = ${BOX}, ov = document.querySelector(".crew-ghost"), grey = ov.querySelector(".crew-ghost-text"), typed = ov.querySelector(".crew-ghost-typed");
    const a = el.getBoundingClientRect(), b = ov.getBoundingClientRect(), cs = getComputedStyle(el), os = getComputedStyle(ov);
    const probe = document.createElement("span"); probe.style.color = "var(--text-3)"; document.body.append(probe);
    const quiet = getComputedStyle(probe).color; probe.remove();
    return { dx: Math.abs(a.left - b.left), dy: Math.abs(a.top - b.top), dw: Math.abs(a.width - b.width), dh: Math.abs(a.height - b.height),
      font: [cs.fontFamily, cs.fontSize, cs.lineHeight, cs.paddingLeft, cs.paddingTop].join("|") === [os.fontFamily, os.fontSize, os.lineHeight, os.paddingLeft, os.paddingTop].join("|"),
      grey: getComputedStyle(grey).color, quiet, typed: getComputedStyle(typed).color, typedText: typed.textContent, events: os.pointerEvents };
  })()`);
  assert.ok(look.dx < 1 && look.dy < 1 && look.dw < 1 && look.dh < 1, `the layer sits exactly over the box: ${JSON.stringify(look)}`);
  assert.ok(look.font, "in the box's own font, size, line height and padding");
  assert.equal(look.grey, look.quiet, "the grey words are the skin's --text-3");
  assert.equal(look.typed, "rgba(0, 0, 0, 0)", "the typed text in the layer is see-through");
  assert.equal(look.typedText, "Can you check the");
  assert.equal(look.events, "none", "the layer never takes a click");
  if (SHOTS) writeFileSync(join(SHOTS, "ghost-dark-desktop.png"), await page.shot());

  await page.press("Tab");
  await page.settle();
  assert.equal(await value(page), "Can you check the" + want, "Tab put the grey words into the box");
  assert.deepEqual(await page.eval(`(() => { const el = ${BOX}; return [document.activeElement === el, el.selectionStart === el.value.length]; })()`), [true, true], "the cursor stays in the box, at the end");
  assert.equal(await page.eval(ghostText), "", "and the grey words are gone");
  assert.deepEqual(page.errors, []);
});

test("demo mode: Esc drops them, typing something else drops them, typing the same words keeps the rest; → takes them", { skip: SKIP }, async () => {
  const page = await open(DEMO_CHAT, { theme: "light" });
  await typeIn(page, "Could you look at the");
  const want = demoSuggestion("Could you look at the");
  await page.waitValue(ghostText, want, "the grey words", 5_000);
  if (SHOTS) writeFileSync(join(SHOTS, "ghost-light-desktop.png"), await page.shot());

  await page.press("Escape");
  await page.settle();
  assert.equal(await page.eval(ghostText), "", "Esc dropped them");
  assert.equal(await value(page), "Could you look at the", "and left the text as it was");
  await sleep(900);
  assert.equal(await page.eval(ghostText), "", "nothing comes back while the text stays the same");

  await page.type(" ");
  await page.waitValue(ghostText, demoSuggestion("Could you look at the "), "new grey words after the next pause", 5_000);
  const rest = await page.eval<string>(ghostText);
  await page.type(rest.slice(0, 3)); // the very words it suggests: the rest stays, at once
  await page.settle();
  assert.equal(await page.eval(ghostText), rest.slice(3), "typing what it suggests keeps the rest");
  await page.type("Z"); // anything else: gone at once
  await page.settle();
  assert.equal(await page.eval(ghostText), "", "typing something else dropped them");

  await page.press("Backspace");
  const before = await value(page);
  const again = demoSuggestion(before);
  assert.ok(again, "demo mode has words for this too");
  await page.waitValue(ghostText, again, "grey words again after the pause", 5_000);
  await page.press("ArrowRight");
  await page.settle();
  assert.equal(await value(page), before + again, "→ at the end takes them too");
  await sleep(900);
  assert.equal(await page.eval(ghostText), "", "taking them asks for nothing more until the next key");
  assert.deepEqual(page.errors, []);
});

test("demo mode: the cursor away from the end hides them; another chat leaves none behind", { skip: SKIP }, async () => {
  const page = await open(DEMO_CHAT);
  await typeIn(page, "Please summarise the");
  await page.waitValue(ghostText, demoSuggestion("Please summarise the"), "the grey words", 5_000);
  await page.press("ArrowLeft");
  await page.settle();
  assert.equal(await page.eval(ghostText), "", "the cursor not at the end: none shown");
  await page.press("End");
  await page.settle();

  await page.click(`document.querySelector("button.crew-new")`, "New chat");
  await page.waitValue(`${BOX}.value`, "", "the new chat's empty box", 5_000);
  assert.equal(await page.eval(ghostText), "", "no grey words carried into the new chat");
  await page.click(`[...document.querySelectorAll("button, [role=button]")].find((b) => b.textContent.includes("OP-02 run-of-show"))`, "the first chat");
  await page.waitValue(`${BOX}.value`, "Please summarise the", "the first chat's draft back", 5_000);
  await sleep(900);
  assert.equal(await page.eval(ghostText), "", "none come back stale with it, and a draft coming back asks for nothing");
  await page.eval(`(() => { const el = ${BOX}; el.focus(); el.setSelectionRange(el.value.length, el.value.length); })()`);
  await page.type(" notes");
  await page.waitValue(ghostText, demoSuggestion("Please summarise the notes"), "grey words for this chat once it's typed in", 5_000);
  assert.deepEqual(page.errors, []);
});

test("a phone: no grey words, and nothing asked", { skip: SKIP }, async () => {
  const page = await open(DEMO_CHAT, { size: { width: 390, height: 844 }, phone: true });
  await page.eval(`(() => { const el = ${BOX}; el.focus(); })()`);
  await page.type("Can you check the");
  await sleep(1_000);
  assert.equal(await page.eval(`document.querySelectorAll(".crew-ghost").length`), 0, "no layer at all without a keyboard");
});

test("out of demo mode: switched off in Settings, not a keystroke reaches the model; on, the box's end does and its words show", { skip: SKIP }, async () => {
  const set = await open(`?view=settings&section=features`, { ready: `document.querySelector('button[role=switch][aria-label^="Chat Autocomplete:"]')` });
  await page_switch(set, "Chat Autocomplete", false);
  const page = await open(`?crew=chat&profile=default&session=morning-chat`);
  assert.equal(await page.eval(`document.querySelectorAll(".crew-ghost").length`), 0, "off: no layer");
  const n = asked.length;
  await typeIn(page, "Can you check the");
  await sleep(1_200);
  assert.equal(asked.length, n, "off: nothing went to the model");
  assert.equal(await page.eval(ghostText), "");

  await page_switch(set, "Chat Autocomplete", true);
  const on = await open(`?crew=chat&profile=default&session=morning-chat`);
  await on.fill(BOX, "Can you check the please", "the message box");
  await on.waitValue(ghostText, " the backups and tell me", "the stand-in model's words, grey", 5_000);
  assert.equal(asked.at(-1), "Can you check the please", "the box's text went, once the typing paused");
  assert.equal(asked.length, n + 1, "one request for one pause");
  if (SHOTS) writeFileSync(join(SHOTS, "ghost-dark-desktop-live.png"), await on.shot());
  assert.deepEqual([...set.errors, ...page.errors, ...on.errors], []);
});

/** Settings → Features: set a switch with a real click, and wait for the server to say so. */
async function page_switch(page: Page, label: string, on: boolean) {
  const sw = `document.querySelector('button[role=switch][aria-label^=${JSON.stringify(label + ":")}]')`;
  await page.waitFor(sw, `the ${label} switch`, 10_000);
  if ((await page.eval<string>(`${sw}.getAttribute("aria-checked")`)) !== String(on)) await page.mouse(sw, label);
  await page.waitValue(`${sw}.getAttribute("aria-checked")`, String(on), `${label} ${on ? "on" : "off"}`, 5_000);
  assert.equal((await client(box).get("/os/api/features")).data.features.chatComplete, on);
}

const MORNING = "?crew=chat&profile=default&session=morning-chat";
/** The box emptied as typing empties it (nothing to ask about). */
async function clear(page: Page) {
  await page.fill(BOX, "", "the message box");
  await page.waitValue(`${BOX}.value`, "", "an empty box");
}
/** Typed into the box, then until the stand-in model has the request (it's thinking): its number, and the page's. */
async function thinking(page: Page, text: string) {
  const n = asked.length;
  await page.eval(`window.__seen.length = 0`);
  await typeIn(page, text);
  await until(() => asked.length > n, "the request to reach the model");
  const at = await page.eval<number>(`window.__complete.length - 1`);
  assert.equal(await page.eval(`window.__complete[${at}].done`), false, "the page is still waiting for it");
  return { n: asked.length - 1, at };
}
/** What was asked is stopped: by the page, then by the OS at the model; and long after it would have answered, its
 *  words never showed. */
async function stopped(page: Page, w: { n: number; at: number }, what: string) {
  await page.waitValue(`(() => { const r = window.__complete[${w.at}]; return !!r && (r.aborted || r.said?.why === "off"); })()`, true, `${what}: the page's request stopped`, 3_000);
  await until(() => cut.includes(w.n), `${what}: the OS letting go of the model's request`);
  await sleep(SLOW + 400);
  const seen = await page.eval<string[]>(`window.__seen`), word = WORDS[w.n % WORDS.length];
  assert.ok(!seen.some((t) => t.includes(word)), `${what}: its words never showed (seen: ${JSON.stringify(seen)})`);
}

test("a slow model: more typing, Esc before anything shows, the cursor moving, a selection and leaving the box each stop the request, and its words never show", { skip: SKIP }, async () => {
  delay = SLOW;
  answer = NUMBERED;
  const page = await open(MORNING);
  const ways: [string, () => Promise<unknown>][] = [
    ["Esc before anything shows", () => page.press("Escape")],
    ["the cursor moving", () => page.press("ArrowLeft")],
    ["a selection", () => page.press("ArrowLeft", { shift: true })],
    ["leaving the box", () => page.eval(`${BOX}.blur()`)],
    ["more typing", () => page.type(" now")],
  ];
  for (const [what, act] of ways) {
    await clear(page);
    const w = await thinking(page, "Can you check on");
    await act();
    await stopped(page, w, what);
  }
  assert.equal(await value(page), "Can you check on now", "the text is only ever what was typed");
  // and the request the last typing made is the one that shows, once the model answers
  await page.waitValue(`(${ghostText}).startsWith(" the ")`, true, "the newest request's words", 5_000);
  assert.deepEqual(page.errors, []);
});

test("a slow model: another chat with the same draft, Enter, the Send button and a new chat's first message each stop the request", { skip: SKIP }, async () => {
  delay = SLOW;
  answer = NUMBERED;
  const page = await open(MORNING);
  const row = (title: string) => `[...document.querySelectorAll("button, [role=button]")].find((b) => b.textContent.includes(${JSON.stringify(title)}))`;
  const chat = async (title: string) => { await page.waitFor(row(title), `${title} in the chat list`); await page.click(row(title), title); };
  const replied = async () => { await until(() => hermes.streams.size > 0, "the message reaching Hermes"); hermes.send("run.completed", {}, true); };
  const draft = "Can you check on";

  // the evening chat holds the very draft the morning chat is about to ask about
  await clear(page);
  await chat("Evening check");
  await page.waitFor(`document.querySelector(".crew-composer textarea")`, "the evening chat's box");
  await clear(page);
  const first = await thinking(page, draft);
  await page.press("Escape");
  await stopped(page, first, "Esc in the evening chat");
  await chat("Morning check");
  await page.waitValue(`${BOX}.value`, "", "the morning chat's own empty box", 5_000);
  const w = await thinking(page, draft);
  const before = await page.eval<number>(`window.__complete.length`);
  await chat("Evening check");
  await page.waitValue(`${BOX}.value`, draft, "the evening chat's draft, the same words", 5_000);
  await stopped(page, w, "another chat holding the same draft");
  assert.equal(await page.eval(`window.__complete.length`), before, "a draft coming back asks for nothing");
  assert.equal(await page.eval(ghostText), "");

  // Enter sends it
  const enter = await thinking(page, " it");
  await page.press("Enter");
  await stopped(page, enter, "Enter");
  await replied();
  await page.waitValue(`${BOX}.value`, "", "the box emptied by the send", 5_000);

  // the Send button (clicked without the box losing the keys first)
  await chat("Morning check");
  await page.waitValue(`${BOX}.value`, draft, "the morning chat's draft back", 5_000);
  const button = await thinking(page, " that");
  await page.click(`[...document.querySelectorAll(".composer-bar button.btn.primary")].find((b) => b.textContent.includes("Send"))`, "Send");
  await stopped(page, button, "the Send button");
  await replied();

  // a new chat: its first message makes the chat, and nothing asked before outlives it
  await page.click(`document.querySelector("button.crew-new")`, "New chat");
  await page.waitValue(`${BOX}.value`, "", "the new chat's empty box", 5_000);
  const fresh = await thinking(page, draft);
  await page.press("Enter");
  await stopped(page, fresh, "a new chat's first message");
  await replied();
  assert.equal(await page.eval(ghostText), "");
  assert.deepEqual(page.errors, []);
});

test("an input method and a paste stop what's on its way and ask nothing; Enter while composing never sends", { skip: SKIP }, async () => {
  delay = SLOW;
  answer = NUMBERED;
  const page = await open(MORNING);
  const ev = (js: string) => page.eval(`(() => { const el = ${BOX}; ${js} })()`);

  await clear(page);
  const ime = await thinking(page, "Can you check on");
  await ev(`el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));`);
  await stopped(page, ime, "an input method starting");
  const asks = await page.eval<number>(`window.__complete.length`);
  await ev(`el.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "に" }));`);
  await page.type(" にほ"); // what the input method writes while it composes
  // Enter that picks the input method's word: it never sends the message (both native flags and plain Enter while composing)
  await ev(`el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, isComposing: true, bubbles: true, cancelable: true }));`);
  await ev(`const k = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }); Object.defineProperty(k, "keyCode", { get: () => 229 }); el.dispatchEvent(k);`);
  await ev(`el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));`);
  // switching autocomplete off mid-composition while focused must not forget composing state and send on unmarked Enter
  assert.equal((await client(box).put("/os/api/features", { chatComplete: false })).status, 200);
  try {
    await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 0, "autocomplete turned off mid-composition", 5_000);
    await ev(`el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));`);
    await ev(`el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "にほ" }));`);
    await sleep(1_200);
    assert.equal(await value(page), "Can you check on にほ", "Enter while composing sent nothing");
    assert.equal(hermes.streams.size, 0, "nothing reached Hermes");
    assert.equal(await page.eval(`window.__complete.length`), asks, "what the input method wrote asked for nothing");
  } finally { assert.equal((await client(box).put("/os/api/features", { chatComplete: true })).status, 200); }
  await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 1, "autocomplete restored after IME test", 5_000);

  await clear(page);
  const pasted = await thinking(page, "Can you check on");
  await ev(`el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }));`);
  await stopped(page, pasted, "a paste");
  const after = await page.eval<number>(`window.__complete.length`);
  await page.type(" the notes from the last call"); // the paste's own text, as the browser puts it in
  await sleep(1_200);
  assert.equal(await page.eval(`window.__complete.length`), after, "a paste's text asks for nothing");
  // typing after it does
  const n = asked.length;
  await page.type(" and");
  await until(() => asked.length > n, "typing after a paste asking again");
  await page.press("Escape");
  assert.deepEqual(page.errors, []);
});

test("switched off from somewhere else while the box is open, and while the model is thinking: it stops at once and asks nothing more", { skip: SKIP }, async () => {
  const page = await open(MORNING);
  const api = client(box);
  await clear(page);
  await typeIn(page, "Can you check the please");
  await page.waitValue(ghostText, " the backups and tell me", "the grey words", 5_000);

  // missed features event while offline: SSE reconnect (hello) refreshes switches and clears the open box's grey words
  await page.eval(`window.__dropFeatures = true`);
  assert.equal((await api.put("/os/api/features", { chatComplete: false })).status, 200);
  await sleep(300);
  assert.equal(await page.eval(ghostText), " the backups and tell me", "missed event: still shown until reconnect");
  await page.eval(`window.__dropFeatures = false; window.__es.at(-1).dispatchEvent(new MessageEvent("hello", { data: JSON.stringify({ unread: 0 }) }));`);
  await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 0, "reconnect hello refreshes features and removes the layer", 5_000);
  assert.equal((await api.put("/os/api/features", { chatComplete: true })).status, 200);
  await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 1, "on again before live toggle-off test", 5_000);

  await clear(page);
  await typeIn(page, "Can you check the please");
  await page.waitValue(ghostText, " the backups and tell me", "the grey words", 5_000);

  assert.equal((await api.put("/os/api/features", { chatComplete: false })).status, 200);
  await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 0, "the open box's layer gone, pushed from the server", 5_000);
  const asks = await page.eval<number>(`window.__complete.length`), n = asked.length;
  await page.type(" and the reviews");
  await sleep(1_200);
  assert.equal(await page.eval(`window.__complete.length`), asks, "off: the open box asks nothing");
  assert.equal(asked.length, n, "off: nothing reaches the model");

  assert.equal((await api.put("/os/api/features", { chatComplete: true })).status, 200);
  await page.waitValue(`document.querySelectorAll(".crew-ghost").length`, 1, "on again: the layer back", 5_000);
  delay = SLOW;
  answer = NUMBERED;
  await clear(page);
  const w = await thinking(page, "Can you check on");
  assert.equal((await api.put("/os/api/features", { chatComplete: false })).status, 200);
  await stopped(page, w, "switched off while the model was thinking");
  assert.equal(await page.eval(`document.querySelectorAll(".crew-ghost").length`), 0);
  assert.equal((await api.put("/os/api/features", { chatComplete: true })).status, 200);
  assert.deepEqual(page.errors, []);
});

test("a second line, a narrow window, a box that scrolls, attachment chips above it, and what a screen reader hears", { skip: SKIP }, async () => {
  answer = (prompt) => (prompt.endsWith("instru") ? "instrumentationally sound plan" : "the backups and tell me");
  const page = await open(MORNING);
  await clear(page);
  await typeIn(page, "First line of the note\nand the second one");
  await page.waitValue(ghostText, " the backups and tell me", "the grey words", 5_000);
  // where the grey words start, against a copy of the box made from every one of its styles (not the layer's list):
  // the end of the typed text, on its second line
  const place = await page.eval<any>(`(() => {
    const el = ${BOX}, cs = getComputedStyle(el), m = document.createElement("div");
    for (const k of cs) m.style.setProperty(k, cs.getPropertyValue(k));
    Object.assign(m.style, { position: "absolute", left: "0px", top: "0px", visibility: "hidden", height: "auto", overflow: "hidden" });
    m.textContent = el.value;
    const end = document.createElement("span"); end.textContent = "\\u200b"; m.append(end);
    document.body.append(m);
    const mr = m.getBoundingClientRect(), er = end.getBoundingClientRect();
    m.remove();
    const ov = document.querySelector(".crew-ghost"), or = ov.getBoundingClientRect(), gr = ${GHOST}.getClientRects()[0], a = el.getBoundingClientRect();
    return { x: er.left - mr.left, y: er.top - mr.top, gx: gr.left - or.left, gy: gr.top - or.top, line: parseFloat(cs.lineHeight),
      over: Math.max(Math.abs(a.left - or.left), Math.abs(a.top - or.top), Math.abs(a.width - or.width), Math.abs(a.height - or.height)) };
  })()`);
  assert.ok(place.over < 1, `the layer sits over the box: ${JSON.stringify(place)}`);
  assert.ok(Math.abs(place.x - place.gx) < 1 && Math.abs(place.y - place.gy) < 1, `the grey words start where the typed text ends: ${JSON.stringify(place)}`);
  assert.ok(place.gy >= place.line * 0.9, `…on the second line: ${JSON.stringify(place)}`);
  const sr = await page.eval<any>(`(() => { const s = document.querySelector(".crew-ghost-sr"), r = s.getBoundingClientRect(); return { role: s.getAttribute("role"), live: s.getAttribute("aria-live"), text: s.textContent, w: r.width, h: r.height }; })()`);
  assert.deepEqual([sr.role, sr.live, sr.text], ["status", "polite", "Suggestion: the backups and tell me. Press Tab to accept, Escape to dismiss."], "a screen reader is told, politely");
  assert.ok(sr.w <= 1 && sr.h <= 1, "and nothing of it shows on screen");
  assert.equal(await page.eval(`getComputedStyle(${GHOST}).opacity`), "0.75", "the skin's quiet colour, a little quieter");
  if (SHOTS) writeFileSync(join(SHOTS, "ghost-multiline-desktop.png"), await page.shot());

  // attachment chips coming above the box push it down: the layer follows
  const followed = async (what: string) => {
    await page.settle();
    const off = await page.eval<number>(`(() => { const a = ${BOX}.getBoundingClientRect(), b = document.querySelector(".crew-ghost").getBoundingClientRect(); return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)); })()`);
    assert.ok(off < 1, `${what}: the layer still over the box (${off}px out)`);
    assert.equal(await page.eval(ghostText), " the backups and tell me", `${what}: the grey words still there`);
  };
  const top = await page.eval<number>(`${BOX}.offsetTop`);
  await page.eval(`(() => { const chips = document.createElement("div"); chips.id = "test-chips"; chips.style.height = "40px"; const el = ${BOX}; el.parentElement.insertBefore(chips, el); })()`);
  await followed("chips above it");
  assert.ok((await page.eval<number>(`${BOX}.offsetTop`)) > top, "the chips really moved the box down inside the composer");
  await page.eval(`document.getElementById("test-chips").remove()`);
  await followed("chips gone again");
  await page.press("Escape");
  await page.settle();
  assert.equal(await page.eval(`document.querySelector(".crew-ghost-sr").textContent`), "", "Esc: nothing more to tell");

  // a box whose text is taller than it is: never grey words drawn out of step with a scrolled text
  await clear(page);
  const lines = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the long note`).join("\n");
  await typeIn(page, lines + "\nand then the last one");
  await page.waitFor(`(() => { const r = window.__complete.at(-1); return r?.done && r.said?.suggestion; })()`, "the model's answer for the long note", 5_000);
  await page.settle();
  assert.ok(await page.eval<boolean>(`${BOX}.scrollHeight > ${BOX}.clientHeight`), "the box scrolls");
  assert.equal(await page.eval(ghostText), "", "a box that scrolls shows none");

  // a narrow window: the word the grey words finish would wrap onto the next line and move the typed text, so none show;
  // the window wide again, they do
  // (a box with lines to spare, as a taller box has: this box is otherwise just its text's height, so a wrapped word would
  // also overflow it, and that alone would hide the words)
  await clear(page);
  await page.eval(`(() => { const s = document.createElement("style"); s.id = "test-room"; s.textContent = ".crew-composer textarea { min-height: 160px !important; }"; document.head.append(s); })()`);
  await page.resize({ width: 760, height: 860 });
  await page.settle();
  const line = await page.eval<string>(`(() => {
    const el = ${BOX}, cs = getComputedStyle(el), m = document.createElement("div");
    for (const k of cs) m.style.setProperty(k, cs.getPropertyValue(k));
    Object.assign(m.style, { position: "absolute", left: "0px", top: "0px", visibility: "hidden", height: "auto", minHeight: "0px", maxHeight: "none" });
    const t = document.createElement("span");
    m.append(t);
    document.body.append(m);
    const rows = (text) => { t.textContent = text; return new Set([...t.getClientRects()].map((r) => Math.round(r.top))).size; }; // its lines, one box each
    let s = "Please plan the";
    for (let i = 0; i < 400 && !(rows(s + " instru") === 1 && rows(s + " instrumentationally") === 2); i++) s += " a";
    m.remove();
    return s + " instru";
  })()`);
  assert.ok(line.endsWith(" instru") && line.length < 400, `a line the finished word wraps from: ${line}`);
  await typeIn(page, line);
  await page.waitValue(`(() => { const r = window.__complete.at(-1); return r?.done ? r.said?.suggestion : null; })()`, "mentationally sound plan", "the model's answer", 5_000);
  await page.settle();
  assert.equal(await page.eval(ghostText), "", "the finished word would wrap: none shown");
  assert.ok(!(await page.eval<string[]>(`window.__seen`)).some((t) => t.includes("mentationally")), "never drawn, not even for a moment");
  await page.resize({ width: 1280, height: 860 });
  await page.waitValue(`(${ghostText}).startsWith("mentationally")`, true, "the window wide again: the grey words show", 5_000);
  assert.deepEqual(page.errors, []);
});
