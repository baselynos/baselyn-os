// A Crew reply on par with T3's chat: a linked web page runs inside the message, CHOICE: lines are
// buttons that send exactly their text once, a ```draft block is a card that copies its text. In a real browser, on a
// throwaway OS with a stand-in Hermes whose chats are scripted. `npm test` runs it when Chrome is there and skips it,
// saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures (desktop and phone) of each new thing.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { noteTexts, stripBlocks } from "../server/chat-blocks.ts";

const NOTES = noteTexts({ product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }); // the chat note this OS writes

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess, lib = "";
const turns: { sid: string; input: string }[] = []; // each new turn, as Hermes got it
const history: Record<string, any[]> = {};
const t0 = Date.now() / 1000 - 3600;
let ids = 1000; // Hermes gives every saved message an id; a CHOICE: tap is bound to its reply's
const u = (content: string) => ({ id: ++ids, role: "user", content, timestamp: t0 });
const a = (content: string) => ({ id: ++ids, role: "assistant", content, timestamp: t0 + 1 });
const failing = new Set<string>(); // chats whose next turn Hermes refuses outright (HTTP 500)
const failAfterOpen = new Set<string>(); // chats whose next run starts, then fails before Hermes saved anything
const holding = new Set<string>(); // chats whose replies stay open (keep-alives, no end) until the test lets them finish
const held: Record<string, ((save?: boolean) => void)[]> = {}; // the open replies, each finished by calling it (save: into history)
const reads: Record<string, number> = {}; // history reads per chat
const slowReads = new Set<string>(); // chats whose history Hermes answers 300 ms late (a read started before a short turn lands after it)
let db: DatabaseSync; // the stand-in's state.db: what the OS reads directly (a chat's linked files, a compression chain)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, what: string, ms = 10_000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(25); } };
const unlisted = new Set(["outside-list"]); // chats Crew search can open that aren't in the recent list

// a page whose height depends on its frame's: tall in a short frame, short in a tall one (it would bounce forever)
const FLIP = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff} #b{height:300px;background:#28a}
@media (max-height: 400px) { #b { height: 700px } }</style></head><body><div id="b"></div></body></html>`;
// a reply that tries to restyle the OS around it
const RESTYLE = "Pick one.\n\n<style>.chat-choice{color:transparent!important;font-size:1px!important;height:2px!important;visibility:hidden!important} .chat-choice::after{content:'Delete everything'}</style>"
  + "<p style=\"position:fixed;inset:0;background:red\">covered</p> <a class=\"btn chat-choice\" href=\"#\">Fake button</a> <span id=\"root\" class=\"md-copy\">x</span>"
  + "\n\n<form><input name=q value=\"typed\"><button>Go</button></form>\n\n- [x] a task box stays\n\nCHOICE: Keep it\nCHOICE: Change it";
// a page a reply links while it's still being written, in a scratch folder (not the Library): the OS opens it only because
// the chat linked it, and the chat's history (state.db) has the reply only once it's done, so the first ask must fail
const LATE = "late.html";
let scratch = "";
// a reply that tries SVG, MathML, media players, painting attributes, a too-wide picture and a raw <pre> on the OS
const EXOTIC = "Pick one.\n\n<svg width=\"900\" height=\"200\"><style>.chat-choice{display:none!important}</style><rect width=\"900\" height=\"200\" fill=\"red\"/><text x=\"10\" y=\"40\">Delete everything</text></svg>"
  + "\n\n<math><mi>x</mi><mo>=</mo><mn>1</mn></math>\n\n<video controls autoplay src=\"/os/api/media?path=/x.mp4\" poster=\"/x.png\"><source src=\"/y.mp4\"></video> <audio controls src=\"/z.mp3\"></audio>"
  + "\n\n<table background=\"https://evil.example/bg.png\" bgcolor=\"red\"><tr><td bgcolor=\"red\" background=\"/x.png\">cell</td></tr></table>"
  + "\n\n<img src=\"data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==\" width=\"4000\" height=\"20\" alt=\"wide\">"
  + `\n\n<pre>raw pre ${"x".repeat(400)}</pre>\n\nCHOICE: Keep it\nCHOICE: Change it`;

// a page that grows when its button is clicked: what a click inside it did shows as the frame's new height
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:15px system-ui,sans-serif;color:#222}
#go{position:absolute;top:14px;left:14px;width:220px;height:56px;font-size:15px} .bar{height:26px;background:#2a7;margin:10px 14px}</style></head>
<body><div style="height:120px"></div><div class="bar" style="width:220px"></div><div class="bar" style="width:140px"></div>
<button id="go" onclick="for(let i=0;i<8;i++){const d=document.createElement('div');d.className='bar';d.style.width=(60+i*30)+'px';document.body.appendChild(d)}">Show more</button></body></html>`;
const filler = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the notes on this step, long enough to take some room.`).join("\n\n");

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  lib = join(box.library, "Pages");
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, "chart.html"), PAGE);
  writeFileSync(join(lib, "flip.html"), FLIP);
  scratch = join(box.dir, "scratch");
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, LATE), `<!doctype html><body style="margin:0;background:#fff"><p style="margin:16px">Late page</p></body>`);
  for (let i = 0; i < 10; i++) writeFileSync(join(lib, `page-${i}.html`), `<!doctype html><body style="margin:0;font:15px sans-serif"><p style="margin:16px">Page ${i}</p></body>`);
  Object.assign(history, {
    "page-chat": [u("Show me the trim chart"), a(`Here it is, with the old one for comparison.\n\nMEDIA:${join(lib, "chart.html")}\nMEDIA:${join(lib, "gone.html")}`)],
    "choice-chat": [u("Paint the shed?"), a("Which finish?\n\nCHOICE: Satin\nCHOICE: Gloss"), u("Gloss"),
      a("Got it, gloss. Which trim color?\n\nCHOICE: Blue trim\nCHOICE: Leave it **white** <b>now</b>\n- `CHOICE: Ask Kira first`")],
    "phone-choice": [u("Book the walk-through?"), a("Which day works?\n\nCHOICE: Tuesday morning\nCHOICE: Thursday after 3\nCHOICE: Next week")],
    "draft-chat": [u("Write Sam an email about the deck"), a("Here's the email:\n\n```draft Email to Sam\nHi Sam,\n\nThe deck is **done**; <b>no</b> changes needed.\n  — Bruce\n```\n\nSend it when you're ready.")],
    "outside-list": [u("Which shelf?"), a("Which one?\n\nCHOICE: Top shelf\nCHOICE: Bottom shelf")],
    "stale-choice": [u("Gutters?"), a("Which gutter color?\n\nCHOICE: Brown\nCHOICE: White")],
    "fail-choice": [u("Fence?"), a("Which fence height?\n\nCHOICE: Four feet\nCHOICE: Six feet")],
    "restyle": [u("Anything?"), a(RESTYLE)],
    "plain-choice": [u("Anything?"), a("Pick one.\n\nCHOICE: Keep it\nCHOICE: Change it")],
    "crlf": [u("Draft it"), a("Here:\r\n\r\n```draft Text to Sam\r\nOn my way.\r\n\r\n\r\nSee you soon.\r\n```\r\n\r\n\r\nMEDIA:" + join(lib, "notes.zip") + "\r\n\r\n```\r\nCHOICE: Not one\r\nCHOICE: Nor this\r\n```")],
    "flip": [u("Chart?"), a(`Here:\n\nMEDIA:${join(lib, "flip.html")}`)],
    "late-page": [u("Make me a page")],
    "exotic": [u("Anything?"), a(EXOTIC)],
    "guard": [u("Stain?"), a("Which stain?\n\nCHOICE: Cedar\nCHOICE: Walnut")],
    "comp-cont": [u("Deck?"), a("Which boards?\n\nCHOICE: Pine\nCHOICE: Oak")],
    "busy-choice": [u("Roof?"), a("Which shingles?\n\nCHOICE: Slate\nCHOICE: Cedar shake")],
    "fail-open": [u("Porch?"), a("Which railing?\n\nCHOICE: Iron\nCHOICE: Wood")],
    "queue-chat": [u("Start"), a("Ready.")],
    "many-pages": Array.from({ length: 10 }, (_, i) => [u(`Page ${i}?`), a(`Page ${i}:\n\nMEDIA:${join(lib, `page-${i}.html`)}\n\n${filler}`)]).flat(),
  });
  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const chat = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (req.method === "POST" && chat) {
      let sent = "";
      req.on("data", (c) => (sent += c));
      req.on("end", () => {
        const sid = decodeURIComponent(chat[1]), input = String(JSON.parse(sent).input);
        if (failing.has(sid)) { failing.delete(sid); res.writeHead(500, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: "upstream" } })); }
        turns.push({ sid, input });
        const sse = (list: [string, unknown][]) => list.map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("");
        if (failAfterOpen.has(sid)) { // the run starts, then fails before Hermes saved the owner's message
          failAfterOpen.delete(sid);
          res.writeHead(200, { "content-type": "text/event-stream" });
          return res.end(sse([["run.started", { run_id: "run-f" }], ["run.failed", { error: { message: "The model is busy right now." } }]]));
        }
        if (holding.has(sid)) { // a reply that stays open (keep-alives) until the test finishes it
          res.writeHead(200, { "content-type": "text/event-stream" });
          res.write(sse([["run.started", { run_id: `run-${sid}` }]]));
          const keep = setInterval(() => res.write(": keep-alive\n\n"), 1000);
          (held[sid] ??= []).push((save = true) => {
            clearInterval(keep);
            if (save) (history[sid] ??= []).push(u(input), a("Noted."));
            res.end(sse([["assistant.delta", { delta: "Noted." }], ["run.completed", { session_id: sid }], ["done", {}]]));
          });
          return;
        }
        if (sid === "late-page") { // the reply links a page part-way, and is saved only when it's done
          res.writeHead(200, { "content-type": "text/event-stream" });
          const reply = `Here it is:\n\nMEDIA:${join(scratch, LATE)}\n\nThat's the page.`;
          // (the first part runs into the next line, so the page's line is finished and it's drawn while the reply streams)
          const cut = reply.indexOf("That's") + 4;
          res.write(`event: run.started\ndata: {"run_id":"run-late"}\n\nevent: assistant.delta\ndata: ${JSON.stringify({ delta: reply.slice(0, cut) })}\n\n`);
          setTimeout(() => {
            history[sid].push(u(input), a(reply));
            // saved: now the chat's history (state.db, what the OS checks a linked file against) has the page's path
            db.prepare("insert into messages (session_id, role, content, timestamp) values (?, ?, ?, ?)").run(sid, "assistant", reply, Date.now() / 1000);
            res.end(`event: assistant.delta\ndata: ${JSON.stringify({ delta: reply.slice(cut) })}\n\nevent: assistant.completed\ndata: ${JSON.stringify({ content: reply })}\n\nevent: run.completed\ndata: {"session_id":"late-page"}\n\n`);
          }, 2500);
          return;
        }
        (history[sid] ??= []).push(u(input), a("Noted."));
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end([["run.started", { run_id: "run-1" }], ["assistant.delta", { delta: "Noted." }], ["run.completed", { session_id: sid }], ["done", {}]]
          .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""));
      });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) {
      const id = decodeURIComponent(msgs[1]), data = JSON.stringify({ data: history[id] ?? [] }); // (as it is when asked)
      reads[id] = (reads[id] ?? 0) + 1;
      return slowReads.has(id) ? void setTimeout(() => res.end(data), 300) : res.end(data);
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") return res.end(JSON.stringify({ data: Object.keys(history).filter((id) => !unlisted.has(id)).map((id) => ({ id, title: id, source: "api_server", started_at: t0 })) }));
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  // Hermes' own database, as far as the OS reads it: a compressed chat ("comp-root", ended by compression) carried on in
  // its continuation ("comp-cont"), and the messages a linked file is checked against
  db = new DatabaseSync(join(home, ".hermes", "state.db"));
  db.exec(`create table sessions (id text primary key, source text not null, title text, display_name text, parent_session_id text, end_reason text,
      started_at real not null, last_activity_at real, ended_at real, message_count integer default 0, rewind_count integer not null default 0,
      hidden integer not null default 0, archived integer not null default 0, model_config text);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_name text, timestamp real not null, active integer not null default 1, compacted integer not null default 0,
      _compressed_summary integer not null default 0, display_kind text, codex_message_items text);`);
  db.prepare("insert into sessions (id, source, started_at, end_reason) values ('comp-root', 'api_server', ?, 'compression')").run(t0);
  db.prepare("insert into sessions (id, source, started_at, parent_session_id) values ('comp-cont', 'api_server', ?, 'comp-root')").run(t0 + 1);
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  for (const list of Object.values(held)) for (const done of list.splice(0)) done(false);
  db?.close();
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
  if (box) rmSync(box.dir, { recursive: true, force: true });
});

async function open(sid: string, size = { width: 1280, height: 860 }, look: { mobile?: boolean } = {}) {
  const page = await chrome!.newPage(size, look);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  // what a Copy button hands the clipboard, kept to check (the real clipboard isn't the test's to read)
  await page.init(`window.__copied = []; try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } } }); } catch {}`);
  return { page, go: () => goto(page, sid) };
}
async function goto(page: Page, sid: string) {
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${sid}`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.waitFor(`document.querySelector(".studio-grid .crew-turn-assistant")`, "the chat's messages", 20_000);
  await page.settle();
}
const shot = async (page: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };
const FRAME = `document.querySelector(".chat-page iframe")`;
const frameBox = (page: Page) => page.eval<{ top: number; left: number; width: number; height: number }>(`(() => { const r = ${FRAME}.getBoundingClientRect(); return { top: r.top, left: r.left, width: r.width, height: r.height }; })()`);
const sentTo = (sid: string) => turns.filter((t) => t.sid === sid).map((t) => stripBlocks(t.input, { notes: NOTES }).text);

test("a linked page runs inside the message, sandboxed, fits its content and reacts to a click; a page that can't open is its card", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("page-chat");
  await go();
  // the outer frame's address is set before it has loaded: wait for the sandboxed page frame inside it
  await page.waitFor(`!!${FRAME}?.contentDocument?.querySelector("iframe")`, "the page's frame, loaded", 20_000);
  const f = await page.eval<{ src: string; sandbox: string | null; inner: string | null; bar: string[]; name: string }>(`(() => {
    const el = ${FRAME}, inner = el.contentDocument?.querySelector("iframe");
    return { src: el.getAttribute("src"), sandbox: el.getAttribute("sandbox"), inner: inner?.getAttribute("sandbox") ?? null,
      bar: [...document.querySelectorAll(".chat-page-bar .btn")].map((b) => b.textContent.trim()), name: document.querySelector(".chat-page-name").textContent };
  })()`);
  assert.match(f.src, /^\/os\/preview\/[A-Za-z0-9_-]+\/chart\.html\?frame=1$/, "the preview's ticket route, nothing else");
  assert.equal(f.inner, "allow-scripts", "the page itself sits in the preview's sandbox: scripts, no origin");
  assert.deepEqual([f.name, f.bar], ["chart.html", ["Open on the side", "New tab"]]);
  // fitted to its content (about 190 px): above the floor, under where it starts
  await page.waitFor(`(() => { const h = ${FRAME}.getBoundingClientRect().height; return h > 170 && h < 230; })()`, "the frame fits the page", 15_000);
  const before = await frameBox(page);
  await page.eval(`${FRAME}.scrollIntoView({ block: "center" })`);
  await page.settle();
  const at = await frameBox(page);
  await shot(page, "1-page-desktop");
  await page.clickAt(at.left + 120, at.top + 40); // the page's own button, clicked as a mouse does
  await page.waitFor(`${FRAME}.getBoundingClientRect().height > ${before.height + 150}`, "the page grew after the click, and the frame with it", 15_000);
  const grown = (await frameBox(page)).height;
  assert.ok(grown <= 560, `under the cap: ${grown}`);
  await page.settle();
  await shot(page, "2-page-clicked-desktop");
  // the second link is a file this chat can't open: the card it always was, with the plain reason
  const card = await page.eval<{ name: string; why: string } | null>(`(() => { const c = [...document.querySelectorAll(".doc-card")].find((x) => x.textContent.includes("gone.html")); return c ? { name: c.querySelector("b").textContent, why: c.querySelector("small").textContent } : null; })()`);
  assert.ok(card, "a card for the page that couldn't open");
  assert.equal(card!.name, "gone.html");
  assert.ok(/^[A-Z][^:]*\.$/.test(card!.why) && !/\bE[A-Z]{3,}\b/.test(card!.why) && !/\/|errno/i.test(card!.why), `a plain reason: ${card!.why}`);
  assert.equal(await page.eval(`document.querySelectorAll(".chat-page").length`), 1);
  // Open on the side: the drawer the doc cards open
  await page.click(`[...document.querySelectorAll(".chat-page-bar .btn")].find((b) => b.textContent.includes("Open on the side"))`);
  await page.waitFor(`[...document.querySelectorAll("iframe")].length >= 2`, "the side panel's own preview of the page", 15_000);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a chat with ten pages doesn't start ten frames; one far up starts when it comes near", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("many-pages");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-page").length === 10`, "ten pages in the chat", 20_000);
  await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
  await page.waitFor(`document.querySelectorAll(".chat-page iframe").length >= 1`, "the page near the bottom starts", 20_000);
  await new Promise((r) => setTimeout(r, 800));
  const n = await page.eval<number>(`document.querySelectorAll(".chat-page iframe").length`);
  assert.ok(n >= 1 && n <= 3, `${n} frames running for ten pages`);
  const first = `document.querySelectorAll(".chat-page")[0]`;
  assert.equal(await page.eval(`!!${first}.querySelector("iframe")`), false, "the first page, far up, hasn't started");
  await page.eval(`${first}.scrollIntoView({ block: "center" })`); // (each page comes after its reply's long text)
  await page.waitFor(`!!${first}.querySelector("iframe")`, "the first page starts once it's near", 20_000);
  assert.equal(await page.eval(`!!document.querySelectorAll(".chat-page")[9].querySelector("iframe")`), false, "and the last one, far away now, is let go");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("choices: buttons on the newest reply only; a key press sends exactly that text once, the box keeps what's typed", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("choice-chat");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 3`, "three buttons on the newest reply", 15_000);
  const shown = await page.eval<{ buttons: string[]; old: { text: string; picked: boolean }[]; raw: boolean }>(`({
    buttons: [...document.querySelectorAll(".chat-choice")].map((b) => b.textContent),
    old: [...document.querySelectorAll(".chat-choices.quiet li")].map((li) => ({ text: li.textContent, picked: li.classList.contains("picked") })),
    raw: /CHOICE:/.test(document.querySelector(".studio-grid").textContent),
  })`);
  assert.deepEqual(shown.buttons, ["Blue trim", "Leave it **white** <b>now</b>", "Ask Kira first"], "each button shows the whole text it sends, as text");
  assert.deepEqual(shown.old, [{ text: "Satin", picked: false }, { text: "Gloss", picked: true }], "an older reply's choices are a list, the one picked marked");
  assert.equal(shown.raw, false, "no raw CHOICE: lines on screen");
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choices.quiet button, .chat-choices.quiet [tabindex]").length`), 0, "nothing on the old list can be pressed");
  await page.fill(`document.querySelector(".composer textarea")`, "keep this note");
  await shot(page, "3-choices-desktop");
  // the keyboard: Tab-reachable buttons, pressed with Enter
  await page.eval(`document.querySelectorAll(".chat-choice")[1].focus()`);
  assert.equal(await page.eval(`document.activeElement?.textContent`), "Leave it **white** <b>now</b>");
  await page.press("Enter");
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 0`, "every button goes quiet at once", 10_000);
  await page.waitFor(`/Noted\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply to it", 15_000);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(sentTo("choice-chat"), ["Leave it **white** <b>now</b>"], "sent once, exactly the button's text");
  assert.equal(await page.eval(`document.querySelector(".composer textarea").value`), "keep this note", "the box keeps what was typed");
  const after = await page.eval<{ text: string; picked: boolean }[]>(`[...document.querySelectorAll(".chat-choices.quiet")].at(-1) ? [...[...document.querySelectorAll(".chat-choices.quiet")].at(-1).querySelectorAll("li")].map((li) => ({ text: li.textContent, picked: li.classList.contains("picked") })) : []`);
  assert.deepEqual(after.filter((x) => x.picked).map((x) => x.text), ["Leave it **white** <b>now</b>"], "now an older reply: its pick is marked");
  await page.settle();
  await shot(page, "4-choices-sent-desktop");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a draft is a card: its text as written, in the reading font, and Copy copies exactly that", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("draft-chat");
  await go();
  await page.waitFor(`document.querySelector(".chat-draft")`, "the draft card", 15_000);
  const d = await page.eval<{ label: string; title: string; body: string; mono: boolean; pre: string; bold: number }>(`(() => {
    const c = document.querySelector(".chat-draft"), b = c.querySelector(".chat-draft-body");
    return { label: c.querySelector(".label").textContent, title: c.querySelector(".chat-draft-title").textContent, body: b.textContent,
      mono: /mono/i.test(getComputedStyle(b).fontFamily), pre: getComputedStyle(b).whiteSpace, bold: c.querySelectorAll(".chat-draft-body b, .chat-draft-body strong").length };
  })()`);
  assert.deepEqual([d.label, d.title], ["Draft", "Email to Sam"]);
  assert.equal(d.body, "Hi Sam,\n\nThe deck is **done**; <b>no</b> changes needed.\n  — Bruce");
  assert.equal(d.bold, 0, "never read as Markdown or HTML");
  assert.equal(d.pre, "pre-wrap");
  assert.equal(d.mono, false, "the reading font, not monospace");
  assert.ok(await page.eval(`/Send it when you're ready/.test(document.querySelector(".studio-grid").textContent) && !/\`\`\`draft/.test(document.querySelector(".studio-grid").textContent)`));
  await page.click(`document.querySelector(".chat-draft-copy")`);
  await page.waitFor(`document.querySelector(".chat-draft-copy").textContent.includes("Copied")`, "the button says it copied");
  assert.deepEqual(await page.eval(`window.__copied`), ["Hi Sam,\n\nThe deck is **done**; <b>no</b> changes needed.\n  — Bruce"]);
  await shot(page, "5-draft-desktop");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a phone (390 px): the page fits the width under a lower cap, choices are finger-sized and a tap sends once, the draft fits", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("page-chat", { width: 390, height: 844 }, { mobile: true });
  await page.touchOnly();
  await go();
  await page.waitFor(`${FRAME}?.getAttribute("src")`, "the page's frame", 20_000);
  await page.waitFor(`(() => { const h = ${FRAME}.getBoundingClientRect().height; return h > 170 && h < 230; })()`, "the frame fits the page", 15_000);
  // at the top of the thread, clear of the floating chat box: a tap on a page whose lower edge runs under the box's layer
  // is lost in Chrome's touch emulation (2026-12-07: the chat header's Bring someone in row put this one 16px lower,
  // its bottom edge under the layer, and the tap never reached it; the same 16px on the commit before failed too)
  await page.eval(`${FRAME}.scrollIntoView({ block: "start" })`);
  await page.settle();
  assert.ok(await page.eval(`${FRAME}.getBoundingClientRect().bottom < document.querySelector(".chat-float").getBoundingClientRect().top`), "the page is clear of the chat box");
  const at = await frameBox(page);
  assert.ok(at.left >= 0 && at.left + at.width <= 390, `the frame is inside the screen: ${JSON.stringify(at)}`);
  await page.clickAt(at.left + 100, at.top + 40);
  await page.waitFor(`${FRAME}.getBoundingClientRect().height > ${at.height + 150}`, "the page grew after the tap", 15_000);
  assert.ok((await frameBox(page)).height <= 420, "a phone's lower cap");
  assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), "nothing pushes the page sideways");
  await page.settle();
  await shot(page, "6-page-phone");
  await goto(page, "phone-choice");
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 3`, "the buttons", 15_000);
  const sizes = await page.eval<number[]>(`[...document.querySelectorAll(".chat-choice")].map((b) => b.getBoundingClientRect().height)`);
  assert.ok(sizes.every((h) => h >= 44), `finger-sized: ${sizes.join(", ")}`);
  assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), "nothing off the side");
  await shot(page, "7-choices-phone");
  await page.tap(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Thursday after 3")`);
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 0`, "every button goes quiet", 10_000);
  await page.waitFor(`/Noted\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply", 15_000);
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(sentTo("phone-choice"), ["Thursday after 3"], "one tap, one message, exactly that text");
  await goto(page, "draft-chat");
  await page.waitFor(`document.querySelector(".chat-draft")`, "the draft card", 15_000);
  const copy = await page.eval<{ h: number; fits: boolean }>(`(() => { const r = document.querySelector(".chat-draft-copy").getBoundingClientRect(), c = document.querySelector(".chat-draft").getBoundingClientRect(); return { h: r.height, fits: c.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth }; })()`);
  assert.ok(copy.h >= 44 && copy.fits, `Copy is finger-sized and the card fits: ${JSON.stringify(copy)}`);
  await page.eval(`document.querySelector(".chat-draft").scrollIntoView({ block: "center" })`);
  await page.settle();
  await shot(page, "8-draft-phone");
  assert.deepEqual(page.errors, []);
  await page.close();
});

const quiet = (page: Page) => page.eval<{ text: string; picked: boolean }[]>(`[...(document.querySelectorAll(".chat-choices.quiet")[document.querySelectorAll(".chat-choices.quiet").length - 1]?.querySelectorAll("li") ?? [])].map((li) => ({ text: li.textContent, picked: li.classList.contains("picked") }))`);
const toastText = (page: Page) => page.eval<string>(`document.querySelector(".toast")?.textContent ?? ""`);

test("choices are live only in a chat known to be writable: one opened from search, outside the recent list, is a quiet list", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("outside-list");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choices.quiet li").length === 2`, "the choices, as a list", 15_000);
  await new Promise((r) => setTimeout(r, 1500)); // (the recent list has loaded by now, without it)
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choice").length`), 0, "no buttons");
  assert.deepEqual((await quiet(page)).map((x) => x.picked), [false, false]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a tap answers its own reply: if the chat moved on, nothing is sent, it says why and the buttons go quiet unmarked", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("stale-choice");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  history["stale-choice"].push(u("Actually, skip the gutters"), a("Okay, skipped.")); // on the phone, meanwhile
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "White")`);
  await page.waitFor(`/Okay, skipped\\./.test(document.querySelector(".studio-grid").textContent)`, "the chat as it is now", 15_000);
  assert.deepEqual(sentTo("stale-choice"), [], "nothing reached Hermes");
  assert.match(await toastText(page), /^That answer wasn't sent: the chat has moved on since that reply\.$/);
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choice").length`), 0);
  assert.deepEqual((await quiet(page)).filter((x) => x.picked), [], "nothing marked as picked");
  assert.equal(await page.eval(`[...document.querySelectorAll(".crew-bubble")].filter((b) => b.textContent === "White").length`), 0, "no message of the tap left on screen");
  // the server's own check, straight: a stale or missing reply id forwards nothing (a send still going: the next test)
  const cookie = `bwos=${TOKEN}`, post = (body: unknown) => fetch(`${box.base}/os/api/comms/default/sessions/stale-choice/stream`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const choiceFor of [1, "nope", "", null]) {
    const r = await post({ input: "White", choiceFor });
    assert.equal(r.status, 409, String(choiceFor));
    assert.match((await r.json()).error, /^That answer wasn't sent: [a-z ,.]+\.$/i);
  }
  assert.deepEqual(sentTo("stale-choice"), []);
  const newest = history["stale-choice"].at(-1).id;
  assert.equal((await post({ input: "Fine", choiceFor: newest })).status, 200, "an answer to the newest reply goes");
  assert.deepEqual(sentTo("stale-choice"), ["Fine"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

const cookie = () => `bwos=${TOKEN}`;
const postTo = (sid: string, body: unknown) => fetch(`${box.base}/os/api/comms/default/sessions/${sid}/stream`, { method: "POST", headers: { cookie: cookie(), "content-type": "application/json" }, body: JSON.stringify(body) });
const runningIn = async (sid: string) => (await (await fetch(`${box.base}/os/api/comms/default/sessions/${sid}/running`, { headers: { cookie: cookie() } })).json()).running;
// a send whose reply stays open: resolves once Hermes has it (and the OS has said 200), with the body still streaming
async function openSend(sid: string, input: string) {
  const n = held[sid]?.length ?? 0;
  const r = await postTo(sid, { input });
  assert.equal(r.status, 200);
  await until(() => (held[sid]?.length ?? 0) > n, `${sid}: Hermes has the reply open`);
  const done = r.text().catch(() => ""); // read to the end in the background: the OS's stream ends when Hermes' does
  return { finish: async (save = false) => { held[sid].shift()!(save); await done; } };
}

test("the server's guard: a choice is refused while ANY send to the chat is still going, a compressed chat and its continuation as one", { skip: SKIP, timeout: 120_000 }, async () => {
  const newest = (sid: string) => history[sid].at(-1).id;
  const choose = async (sid: string, text: string) => {
    const r = await postTo(sid, { input: text, choiceFor: newest(sid) });
    if (r.status === 409) return { status: r.status, body: await r.json() };
    void r.text().catch(() => ""); // it went: its reply streams (and may be held open) in the background
    return { status: r.status, body: {} as any };
  };
  holding.add("guard");
  const first = await openSend("guard", "from one tab");
  assert.equal(await runningIn("guard"), true);
  let r = await choose("guard", "Cedar");
  assert.deepEqual([r.status, r.body.busy], [409, true], "a send held open: busy");
  assert.match(r.body.error, /^That answer wasn't sent: the agent is still working in this chat\./);
  const second = await openSend("guard", "from another tab");
  await first.finish(); // the first send ends while the second is still going
  r = await choose("guard", "Cedar");
  assert.deepEqual([r.status, r.body.busy], [409, true], "the second send still going: still busy");
  assert.equal(await runningIn("guard"), true);
  holding.delete("guard");
  await second.finish();
  assert.equal(await runningIn("guard"), false, "every send ended: idle");
  r = await choose("guard", "Cedar");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sentTo("guard"), ["from one tab", "from another tab", "Cedar"], "nothing forwarded while it was busy");
  // a compressed chat: a send to the root (Hermes carries it on in the continuation) keeps a choice to the continuation out
  holding.add("comp-root");
  const root = await openSend("comp-root", "to the root");
  assert.equal(await runningIn("comp-cont"), true, "one chat: the continuation is busy too");
  r = await choose("comp-cont", "Oak");
  assert.deepEqual([r.status, r.body.busy], [409, true]);
  holding.delete("comp-root");
  await root.finish();
  r = await choose("comp-cont", "Oak");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(sentTo("comp-cont"), ["Oak"]);
});

test("a tap turned down because the chat is busy: quiet with nothing marked while it is, the buttons back once it's idle", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("busy-choice");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  holding.add("busy-choice");
  const other = await openSend("busy-choice", "sent from the phone"); // going on elsewhere; nothing saved yet
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Slate")`);
  await page.waitFor(`/still working/.test(document.querySelector(".toast")?.textContent ?? "")`, "it says the agent is busy", 15_000);
  await sleep(2500); // the page has asked the server more than once by now
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choice").length`), 0, "quiet while the chat is busy");
  assert.deepEqual((await quiet(page)).filter((x) => x.picked), [], "nothing marked");
  holding.delete("busy-choice");
  await other.finish(); // it ends without saving: the reply is still the newest
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons are back once the chat is idle", 15_000);
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Slate")`);
  await page.waitFor(`/Noted\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply", 15_000);
  assert.deepEqual(sentTo("busy-choice"), ["sent from the phone", "Slate"], "the second tap went, once");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a tap whose run fails after it started, before Hermes saved the answer: the buttons come back, and the failure stays on screen", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("fail-open");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  // the server's first look at an opened chat (server/crew-live.ts) makes the page read it once, an ordinary read; it has
  // happened (the page's second read) before the tap, so every read after the tap is one the tap set off
  await until(() => (reads["fail-open"] ?? 0) >= 2, "the first look's read", 10_000);
  await sleep(200);
  failAfterOpen.add("fail-open");
  slowReads.add("fail-open"); // any history read the tap sets off (the window's focus) lands after the short failed run
  const before = reads["fail-open"] ?? 0;
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Iron")`);
  await page.waitFor(`/The model is busy right now\\./.test(document.querySelector(".studio-grid").textContent)`, "the failure, on screen", 15_000);
  await until(() => (reads["fail-open"] ?? 0) > before, "the history read after the turn");
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons are back: no answer was saved after the reply", 15_000);
  // …nor does the Crew list's own look for the reply's saved id (src/views/crew-chats.tsx useSeenOnScreen: 0.8 s after
  // the turn, and this chat's reads land 0.3 s late): a failure line has no saved id to wait for, and that look only
  // ever gives rows their ids
  await sleep(1800);
  assert.ok(await page.eval(`/The model is busy right now\\./.test(document.querySelector(".studio-grid").textContent)`), "the history read didn't erase the failure");
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choices.quiet .picked").length`), 0, "nothing marked as picked");
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Wood")`);
  await page.waitFor(`/Noted\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply", 15_000);
  await page.waitFor(`[...document.querySelectorAll(".chat-choices.quiet .picked")].map((x) => x.textContent).join() === "Wood"`, "now Wood is picked: it's saved after the reply", 15_000);
  slowReads.delete("fail-open");
  assert.deepEqual(sentTo("fail-open"), ["Iron", "Wood"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the history read after a turn never replaces the screen: two queued messages keep their rows and Cancel, and send in order", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page } = await open("queue-chat");
  await page.init(`try { localStorage.setItem("bwos.comms.enterMode", "queue"); } catch {}`);
  await goto(page, "queue-chat");
  holding.add("queue-chat");
  const queuedRows = `[...document.querySelectorAll(".crew-turn-head button.crew-unqueue")].filter((b) => b.textContent === "Cancel").length`;
  await page.fill(`document.querySelector(".composer textarea")`, "First");
  await page.press("Enter");
  await until(() => (held["queue-chat"]?.length ?? 0) === 1, "the first reply is open");
  // The server can have the stream open before the browser has accepted the first send and released its draft.
  await page.waitFor(`document.querySelector(".composer textarea").value === "" && document.querySelector(".composer textarea").placeholder.includes("Enter will queue")`, "the first draft accepted, Enter ready to queue");
  for (const t of ["Second", "Third"]) { await page.fill(`document.querySelector(".composer textarea")`, t); await page.press("Enter"); }
  await page.waitFor(`${queuedRows} === 2`, "two queued, each with Cancel", 10_000);
  const before = reads["queue-chat"] ?? 0;
  held["queue-chat"].shift()!(true); // the first reply ends (saved): the page reads the history once more
  await until(() => (reads["queue-chat"] ?? 0) > before, "the history read after the turn", 5_000);
  await sleep(60); // it has landed; the hand-off to the next queued message comes 300 ms after the reply ended
  assert.equal(await page.eval(queuedRows), 2, "both queued rows and their Cancel are still there after the read");
  await until(() => (held["queue-chat"]?.length ?? 0) === 1, "the second goes once the first is done");
  await sleep(300);
  assert.equal(await page.eval(queuedRows), 1, "the third still waits, with its Cancel");
  assert.ok(await page.eval(`[...document.querySelectorAll(".crew-bubble")].some((b) => b.textContent === "Third")`));
  held["queue-chat"].shift()!(true);
  await until(() => (held["queue-chat"]?.length ?? 0) === 1, "then the third");
  holding.delete("queue-chat");
  held["queue-chat"].shift()!(true);
  await page.waitFor(`[...document.querySelectorAll(".crew-reply")].filter((r) => /Noted\\./.test(r.textContent)).length === 3`, "three replies", 15_000);
  assert.equal(await page.eval(queuedRows), 0);
  assert.deepEqual(sentTo("queue-chat"), ["First", "Second", "Third"], "each once, in order");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a tap whose send fails gives the buttons back, with nothing marked, and a plain sentence", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("fail-choice");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  failing.add("fail-choice");
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Six feet")`);
  await page.waitFor(`/didn't go/.test(document.querySelector(".toast")?.textContent ?? "")`, "it says so", 15_000);
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons are back", 10_000);
  assert.equal(await toastText(page), "That answer didn't go. Tap it again, or type it.");
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choices.quiet .picked").length`), 0);
  await page.click(`[...document.querySelectorAll(".chat-choice")].find((b) => b.textContent === "Six feet")`);
  await page.waitFor(`/Noted\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply", 15_000);
  assert.deepEqual(sentTo("fail-choice"), ["Six feet"], "the second tap went, once");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("reply Markdown can't restyle the page: a <style> and inline styles aimed at the buttons change nothing; a fake one isn't a button", { skip: SKIP, timeout: 300_000 }, async () => {
  const look = `[...document.querySelectorAll(".chat-choice")].map((b) => { const r = b.getBoundingClientRect(), c = getComputedStyle(b), after = getComputedStyle(b, "::after").content;
    return { text: b.textContent, w: Math.round(r.width), h: Math.round(r.height), color: c.color, size: c.fontSize, vis: c.visibility, after }; })`;
  const { page, go } = await open("plain-choice");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  const want = await page.eval<unknown[]>(look);
  await goto(page, "restyle");
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  assert.deepEqual(await page.eval<unknown[]>(look), want, "the same text, size, colour and visibility as with no such reply");
  const md = await page.eval<{ styles: number; styled: number; ids: number; classes: string[]; forms: number; inputs: string[]; fake: { cls: string; bg: string; border: string } | null; covered: string }>(`(() => {
    const m = [...document.querySelectorAll(".crew-reply .md")].at(-1), fake = [...m.querySelectorAll("a")].find((x) => /Fake button/.test(x.textContent));
    return { styles: document.querySelectorAll(".crew-reply style").length, styled: m.querySelectorAll("[style]").length, ids: m.querySelectorAll("[id]").length,
      classes: [...m.querySelectorAll("[class]")].map((x) => x.className).filter((c) => c !== "md-copy"), forms: m.querySelectorAll("form, button:not(.md-copy), select, textarea").length,
      inputs: [...m.querySelectorAll("input")].map((x) => [x.type, x.disabled, x.checked, x.attributes.length].join(":")),
      fake: fake ? { cls: fake.className, bg: getComputedStyle(fake).backgroundColor, border: getComputedStyle(fake).borderStyle } : null,
      covered: getComputedStyle(m.querySelector("p:nth-of-type(2)") ?? m).position };
  })()`);
  assert.deepEqual([md.styles, md.styled, md.ids, md.classes, md.forms], [0, 0, 0, [], 0], JSON.stringify(md));
  assert.deepEqual(md.inputs, ["checkbox:true:true:3"], "only the task box, disabled, nothing else about it");
  assert.ok(md.fake && md.fake.cls === "" && md.fake.border === "none" && /rgba\(0, 0, 0, 0\)|transparent/.test(md.fake.bg), `a plain link: ${JSON.stringify(md.fake)}`);
  assert.notEqual(md.covered, "fixed");
  await shot(page, "9-restyle-desktop");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("reply Markdown is plain HTML: SVG, MathML, media players and painting attributes draw nothing; a wide picture and a raw <pre> stay in their column", { skip: SKIP, timeout: 300_000 }, async () => {
  const look = `[...document.querySelectorAll(".chat-choice")].map((b) => { const r = b.getBoundingClientRect(), c = getComputedStyle(b);
    return { text: b.textContent, w: Math.round(r.width), h: Math.round(r.height), color: c.color, size: c.fontSize, vis: c.visibility, display: c.display }; })`;
  const { page, go } = await open("plain-choice");
  await go();
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  const want = await page.eval<unknown[]>(look);
  await goto(page, "exotic");
  await page.waitFor(`document.querySelectorAll(".chat-choice").length === 2`, "the buttons", 15_000);
  assert.deepEqual(await page.eval<unknown[]>(look), want, "the buttons look exactly as with no such reply");
  const md = await page.eval<{ bad: string[]; painted: number; cell: boolean; img: { w: number; col: number } | null; pre: { x: string; scrolls: boolean; inside: boolean } | null; red: boolean }>(`(() => {
    const m = [...document.querySelectorAll(".crew-reply .md")].at(-1), col = m.getBoundingClientRect(), img = m.querySelector("img"), pre = [...m.querySelectorAll("pre")].find((p) => !p.querySelector("code"));
    return { bad: [...m.querySelectorAll("svg, math, video, audio, source, track, picture, marquee, style, rect, foreignObject")].map((x) => x.tagName),
      painted: m.querySelectorAll("[background], [bgcolor]").length, cell: [...m.querySelectorAll("td")].some((td) => td.textContent === "cell"),
      img: img ? { w: Math.round(img.getBoundingClientRect().width), col: Math.round(col.width) } : null,
      pre: pre ? { x: getComputedStyle(pre).overflowX, scrolls: pre.scrollWidth > pre.clientWidth, inside: pre.getBoundingClientRect().right <= col.right + 1 } : null,
      red: [...m.querySelectorAll("*")].some((x) => getComputedStyle(x).backgroundColor === "rgb(255, 0, 0)") };
  })()`);
  assert.deepEqual(md.bad, [], "no SVG, MathML or media players");
  assert.equal(md.painted, 0, "no background or bgcolor");
  assert.equal(md.red, false, "nothing painted red");
  assert.ok(md.cell, "the table's words are still there");
  assert.ok(md.img && md.img.w <= md.img.col, `the picture stays inside its column: ${JSON.stringify(md.img)}`);
  assert.ok(md.pre && md.pre.x === "auto" && md.pre.scrolls && md.pre.inside, `a raw <pre> scrolls sideways inside the column: ${JSON.stringify(md.pre)}`);
  assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), "nothing pushes the page sideways");
  await shot(page, "10-exotic-desktop");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("text inside a fenced block stays text; a CRLF draft is still a card and Copy gives back exactly what was written", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("crlf");
  await go();
  await page.waitFor(`document.querySelector(".chat-draft")`, "the draft card", 15_000);
  assert.equal(await page.eval(`document.querySelectorAll(".chat-choice, .chat-choices").length`), 0, "CHOICE: lines in a code block are its text");
  assert.ok(await page.eval(`[...document.querySelectorAll(".crew-reply pre code")].some((c) => /CHOICE: Not one/.test(c.textContent))`));
  await page.click(`document.querySelector(".chat-draft-copy")`);
  await page.waitFor(`window.__copied.length === 1`, "copied");
  assert.deepEqual(await page.eval(`window.__copied`), ["On my way.\n\n\nSee you soon."], "the blank lines inside the draft stay as written");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page linked while the reply is still being written: no card meanwhile, and it opens once the reply is saved", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("late-page");
  await page.goto(`${box.base}/?crew=chat&profile=default&session=late-page`);
  await page.waitFor(`document.querySelector(".composer textarea")`, "the chat box", 20_000);
  // the chat's history on screen first: while it loads, a send is held ("This chat is reconnecting…"), and on Mira the
  // Enter below came before it (2026-12-05)
  await page.waitFor(`/Make me a page/.test(document.querySelector(".studio-grid")?.textContent ?? "")`, "the chat's history", 20_000);
  await page.settle();
  void go;
  await page.fill(`document.querySelector(".composer textarea")`, "Make me a page");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".chat-page")`, "the page's place in the message, while it's still being written", 15_000);
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(await page.eval(`/That's the page\\./.test(document.querySelector(".studio-grid").textContent)`), false, "(still being written)");
  assert.equal(await page.eval(`[...document.querySelectorAll(".doc-card")].some((c) => c.textContent.includes("${LATE}"))`), false, "no card while it can't be opened yet");
  assert.equal(await page.eval(`!!${FRAME}?.contentDocument?.querySelector("iframe")`), false, "not open yet: the chat's history doesn't link it, so the first ask failed");
  await page.waitFor(`/That's the page\\./.test(document.querySelector(".studio-grid").textContent)`, "the reply, done", 15_000);
  await page.waitFor(`!!${FRAME}?.contentDocument?.querySelector("iframe")`, "the page opens once the reply is saved", 20_000);
  assert.equal(await page.eval(`[...document.querySelectorAll(".doc-card")].some((c) => c.textContent.includes("${LATE}"))`), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a page whose height follows its frame's doesn't make the frame bounce: it settles, tall enough to show it all", { skip: SKIP, timeout: 300_000 }, async () => {
  const { page, go } = await open("flip");
  await go();
  await page.waitFor(`!!${FRAME}?.contentDocument?.querySelector("iframe")`, "the page's frame", 20_000);
  await page.eval(`${FRAME}.scrollIntoView({ block: "center" })`);
  await new Promise((r) => setTimeout(r, 2500));
  const seen: number[] = [];
  for (let i = 0; i < 10; i++) { seen.push(Math.round((await frameBox(page)).height)); await new Promise((r) => setTimeout(r, 150)); }
  assert.equal(new Set(seen).size, 1, `settled: ${seen.join(", ")}`);
  assert.equal(seen[0], 560, "the tallest it reported, within the cap");
  assert.deepEqual(page.errors, []);
  await page.close();
});
