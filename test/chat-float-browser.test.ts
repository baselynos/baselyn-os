// The chat box floating over the end of the conversation (src/components/ChatFloat.tsx; Crew chat in
// src/views/comms.tsx, Rooms in src/views/rooms.tsx), in a real browser on a throwaway OS with a stand-in Hermes.
// after T3 Code's chat.
//   a. no strip: the thread's scroll area reaches the bottom of the pane, and nothing full width with a background or
//      a top line of its own sits behind the box
//   b. at the end the last thing in the chat (a message, the working line, the following line) ends above the box's top
//      edge: as it opens, after the box grows (several lines typed) and with the read-only banner instead of the box
//   c. scrolled up: Jump to the latest shows, solid and bordered, clear of the reading column's text on a desktop
//      window, hidden while the / list is open; pressed, it lands at the end and goes away
//   d. scrolled up while a reply streams: the chat stays where it is and the button gets its "new below" mark; back at
//      the end, the stream is followed
//   e. a message sent while scrolled up goes to the end
//   f. the thread's scrollbar stays reachable beside the box: a click on its track there pages the thread
//   g. a phone: the last message clears the box, the button is at least 44px
//   h. Rooms: the same float and button, the box capped to the room's message column
//   i. the thread growing by itself (a tool's details opened) keeps the end in view; scrolled up it's no news
//   j. a queued message as the last row: the reply streaming above it still marks the button
//   k. Find in a conversation: a match behind the box isn't on screen, so stepping to it brings it above the box
//   l. Rooms after a failed refresh (the error screen, then the room again): the button still works
//   m. a "new below" mark goes once the reader is back at the end by any way (here the box shrinking), not only by
//      scrolling, so it doesn't come back when they scroll up again
//   Also: the box growing never sets off a ResizeObserver loop (a); the keyboard reaches a room's thread with Tab and
//   sees its focus ring, a click doesn't (h); Find with a word arriving right after its jump, and with the match
//   already in view (k).
// Ordering is held with waits on what the page shows, never sleeps. `npm test` runs it when Chrome is there and skips
// it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures; BWOS_TEST_DIST=<folder> runs it against a UI built
// elsewhere (an older commit's, to see it fail there) instead of building this one.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const GIVEN_DIST = process.env.BWOS_TEST_DIST;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess;
const t0 = Math.floor(Date.now() / 1000) - 7200;
const now = () => Date.now() / 1000;
const streams = new Set<ServerResponse>();
const bySid = new Map<string, ServerResponse>();
let runs = 0;
const holdFirst = new Set<string>(); // chats whose reply waits for the test before its first words
const waiting = new Map<string, (res: ServerResponse) => void>();
// a chat's reply stream, once the stand-in Hermes has it open
const streamOf = (sid: string) => new Promise<ServerResponse>((r) => { const open = bySid.get(sid); if (open) r(open); else waiting.set(sid, r); });

// a made-up chat about a garage shelving build: long prose, a table and a code block
const PROSE = [
  "Here's where the shelving plan stands. The back wall is 11 feet 4 inches wide, and the studs run on 16-inch centres starting 9 inches from the left corner, so three uprights land cleanly on studs and the fourth needs a cleat. I'd keep the bottom shelf 18 inches off the floor so the mower still slides under it, and the top one at 72 inches, which is about as high as anyone reaches without the step stool.",
  "",
  "Weight is the main thing to get right. Paint cans and the tile offcuts are the heavy loads, roughly 40 pounds a running foot on the middle shelf. Two-by-four ledgers screwed into every stud with 3-inch structural screws carry that with room to spare. Plywood at three quarters of an inch won't sag over a 32-inch span; half inch would, after a summer.",
  "",
  "| Shelf | Height | Depth | Load per foot |",
  "|---|---|---|---|",
  "| Bottom | 18 in | 24 in | 25 lb |",
  "| Middle | 45 in | 20 in | 40 lb |",
  "| Top | 72 in | 16 in | 15 lb |",
  "",
  "```bash",
  "# cut list, three quarter inch ply, 4x8 sheets",
  "echo \"shelf boards: 3 @ 136 x 24, 20, 16\"",
  "echo \"ledgers: 6 @ 136 (2x4)\"",
  "```",
  "",
  "Last thing: the outlet at 50 inches sits right behind the middle shelf. Either drop that shelf to 42 inches or notch the board around the box; notching is quicker, dropping it gives you a taller top bay for the storage bins. Tell me which and I'll update the cut list.",
].join("\n");
const longChat = (n: number) => Array.from({ length: n }, (_, i) => [
  { id: 100 + i * 2, role: "user", content: i === 0 ? "Plan the garage shelves for the back wall." : `Round ${i + 1}: what changes if the middle shelf moves ${i} inches?`, timestamp: t0 + i * 60 },
  { id: 101 + i * 2, role: "assistant", content: i % 2 === 0 ? PROSE : `Moving it ${i} inches changes the cut list only a little. The ledgers stay the same length and the boards stay the same width; only the bay heights shift.\n\n- Bottom bay: ${27 - i} in\n- Top bay: ${27 + i} in\n- Screws: unchanged`, timestamp: t0 + i * 60 + 5 },
]).flat();
const history: Record<string, any[]> = {
  "shelf-plan": longChat(6),
  "shelf-stream": longChat(4),
  "shelf-send": longChat(4),
  "shelf-grow": longChat(4),
  "shelf-mark": longChat(4),
  "shelf-discord": [
    { id: 1, role: "user", content: "Order the plywood for the shelves.", timestamp: t0 },
    { id: 2, role: "assistant", content: PROSE, timestamp: t0 + 5 },
    { id: 3, role: "user", content: "And the screws?", timestamp: t0 + 60 },
    { id: 4, role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: "{}" } }], timestamp: now() },
  ],
};
// a reply whose tool call has a long command: opening its chip grows the thread by itself
const LONG_CMD = JSON.stringify({ command: Array.from({ length: 30 }, (_, i) => `echo "shelf board ${i + 1}: 136 x 20 in, three quarter ply"`).join("\n") });
history["shelf-tools"] = [...longChat(3), { id: 300, role: "user", content: "Print the cut list.", timestamp: t0 + 400 },
  { id: 301, role: "assistant", content: "Printed the cut list. Thirty boards, all from four sheets.", tool_calls: [{ id: "k1", function: { name: "terminal", arguments: LONG_CMD } }], timestamp: t0 + 405 }];
history["shelf-queue"] = longChat(4);
const TITLES: Record<string, string> = { "shelf-mark": "Shelf mark", "shelf-tools": "Cut list", "shelf-queue": "Shelf queue", "shelf-plan": "Garage shelves", "shelf-stream": "Shelf heights", "shelf-send": "Shelf screws", "shelf-grow": "Shelf boards", "shelf-discord": "Plywood order" };
const SOURCE: Record<string, string> = { "shelf-discord": "discord" };

const sse = (res: ServerResponse, event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

before(async () => {
  if (SKIP) return;
  if (GIVEN_DIST) dist = GIVEN_DIST;
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-float-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  chrome = await launch((found as { bin: string }).bin);
  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const stream = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (req.method === "POST" && stream) {
      const sid = decodeURIComponent(stream[1]);
      bySid.set(sid, res);
      waiting.get(sid)?.(res); waiting.delete(sid);
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const input = (() => { try { return String(JSON.parse(body).input ?? ""); } catch { return ""; } })();
        history[sid] = [...(history[sid] ?? []), { id: 500 + ++runs, role: "user", content: input, timestamp: now() }];
      });
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, "run.started", { run_id: `run-${runs + 1}` });
      if (!holdFirst.has(sid)) sse(res, "assistant.delta", { delta: "Checking the shelf plan now." });
      const beat = setInterval(() => res.write(": keepalive\n\n"), 2000);
      streams.add(res);
      res.on("close", () => { clearInterval(beat); streams.delete(res); if (bySid.get(sid) === res) bySid.delete(sid); });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) return res.end(JSON.stringify({ data: history[decodeURIComponent(msgs[1])] ?? [] }));
    if (req.method === "POST" && /\/runs\/[^/]+\/stop$/.test(url.pathname)) {
      for (const s of streams) { sse(s, "run.cancelled", {}); s.end(); }
      return res.end("{}");
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return res.end(JSON.stringify({ data: Object.keys(history).map((id, i) => ({ id, title: TITLES[id], source: SOURCE[id] ?? "api_server", started_at: t0 + i, last_activity_at: t0 + 600 - i })) }));
    }
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; });
  // a room with a long made-up conversation in it (server/rooms.ts keeps rooms as data/rooms/<id>.json)
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  const at = (i: number) => new Date(Date.now() - (40 - i) * 60_000).toISOString();
  const roomMsgs = Array.from({ length: 10 }, (_, i) => ({ id: `m${i}`, at: at(i), from: i % 3 === 0 ? "bruce" : i % 3 === 1 ? "default" : "otto", kind: "message",
    text: i % 3 === 0 ? `@all where are we on the shelves, round ${i / 3 + 1}?` : i % 3 === 1 ? PROSE : "Otto here. The lumber yard has three quarter inch ply in stock; I held four sheets under the shop account until Friday." + (i === 8 ? " Ask for Dale at the counter." : "") }));
  writeFileSync(join(box.dir, "data", "rooms", "shelf-room.json"), JSON.stringify({ id: "shelf-room", name: "Shelf build", members: ["default", "otto"], lead: null, createdAt: at(0), updatedAt: at(10),
    messages: roomMsgs, sessions: {}, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"),
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24) });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  for (const s of streams) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist && !GIVEN_DIST) rmSync(dist, { recursive: true, force: true });
});
// counts "ResizeObserver loop" errors (an observer set off again while it delivers: writes in its own callback)
const RO_LOOPS = `(() => { window.__roLoops = 0; addEventListener("error", (e) => { if (/ResizeObserver loop/.test(e.message)) window.__roLoops++; }); })()`;
const opened = new Set<Page>();
afterEach(async () => {
  for (const p of opened) await p.close().catch(() => {});
  opened.clear();
  for (const s of streams) { sse(s, "run.cancelled", {}); s.end(); }
});

const DESKTOP = { width: 1650, height: 950 }, NARROW = { width: 1024, height: 768 }, PHONE = { width: 390, height: 844 };
async function openChat(session: string, size = DESKTOP, phone = false) {
  const page = await chrome!.newPage(size, { mobile: phone });
  if (phone) await page.touchOnly();
  await page.init(RO_LOOPS);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${session}`);
  await page.waitFor(`document.querySelector(".crew-composer")`, "the chat box", 20_000);
  await page.waitFor(`document.querySelectorAll(".crew-turn").length >= 2`, "the chat's messages", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}
const shot = async (page: Page, name: string, theme: "dark" | "light" = "dark") => {
  if (!SHOTS) return;
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click()); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
  await page.waitFor(`!document.querySelector(".nb-banner")`, "the sign-in notices gone"); // (they fade out: none half-drawn in a picture)
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
  await page.eval(`document.documentElement.dataset.theme = "dark"`);
  await page.settle();
};

type R = { l: number; r: number; t: number; b: number; w: number; h: number };
type Geo = { sc: R; host: R; layer: R; box: R; last: R; gap: number; top: number; gutter: number; jump: R | null; jumpNew: boolean; jumpLook: { bg: string; border: number; z: string } | null };
// where everything is: the thread's scroller, the pane, the layer, the box (or the banner standing in for it), the last
// thing in the thread, how far from the end it's scrolled, and the button
const GEO = (layerSel: string, threadSel: string) => `(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
  const layer = document.querySelector(${JSON.stringify(layerSel)}), host = layer.parentElement, sc = host.querySelector(":scope > .studio-grid");
  const box = layer.querySelector(":scope > .composer-box, :scope > .banner");
  const jump = document.querySelector(".chat-jump"), js = jump && getComputedStyle(jump);
  return { sc: r(sc), host: r(host), layer: r(layer), box: r(box), last: r([...document.querySelectorAll(${JSON.stringify(threadSel)})].at(-1)),
    gap: sc.scrollHeight - sc.scrollTop - sc.clientHeight, top: sc.scrollTop, gutter: sc.offsetWidth - sc.clientWidth,
    jump: r(jump), jumpNew: !!jump?.dataset.new, jumpLook: js && { bg: js.backgroundColor, border: parseFloat(js.borderTopWidth), z: js.zIndex } };
})()`;
const geo = (page: Page) => page.eval<Geo>(GEO(".crew-composer", ".crew-thread > *"));
const scrollTo = async (page: Page, top: string) => { await page.eval(`(() => { const sc = document.querySelector(".studio-grid"); sc.scrollTop = ${top}; })()`); await page.settle(); await page.settle(); };
// the button, shown and done arriving (it slides in 4px)
const JUMP = `document.querySelector(".chat-jump")?.getAnimations().length === 0`;
const opaque = (c: string) => /^rgb\(/.test(c) || /^rgba\(.*,\s*1\)$/.test(c);

test("a, b, f. no strip behind the box; the end clears the box as it opens and as it grows; the scrollbar stays reachable", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await openChat("shelf-plan");
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "the chat opens at its end");
  await shot(page, "desktop-dark-end");
  await shot(page, "desktop-light-end", "light");
  let g = await geo(page);
  // a. the scroll area runs to the bottom of the pane; the layer is see-through with no line on top
  assert.ok(Math.abs(g.sc.b - g.host.b) <= 1, `the thread's scroll area reaches the bottom of the pane (${g.sc.b} vs ${g.host.b})`);
  const band = await page.eval<string[]>(`(() => {
    const layer = document.querySelector(".crew-composer"), host = layer.parentElement, sc = host.querySelector(":scope > .studio-grid");
    const box = layer.querySelector(":scope > .composer-box").getBoundingClientRect(), y = box.top + 4, hw = host.getBoundingClientRect().width;
    return [...host.querySelectorAll("*")].filter((el) => el !== sc && !sc.contains(el) && !layer.querySelector(":scope > .composer-box")?.contains(el)).filter((el) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      const painted = !/rgba\\(0, 0, 0, 0\\)|transparent/.test(cs.backgroundColor) || parseFloat(cs.borderTopWidth) > 0;
      return r.width >= hw * 0.9 && r.top <= y && r.bottom >= y && painted;
    }).map((el) => el.className || el.tagName);
  })()`);
  assert.deepEqual(band, [], "nothing full width with a background or a top line of its own sits behind the box");
  const fade = await page.eval<string>(`getComputedStyle(document.querySelector(".crew-composer")).backgroundImage`);
  assert.match(fade, /^linear-gradient\(.*rgba\(0, 0, 0, 0\)/, "the layer is see-through at its top (a fade to the page only low down)");
  // b. at the end, the last message ends above the box
  assert.ok(g.last.b <= g.box.t, `the last message (${g.last.b}) ends above the box (${g.box.t})`);
  // f. the scrollbar beside the box: hit by a click there, and a click on its track pages the thread
  assert.ok(g.gutter > 0, "the thread has a scrollbar (the case this checks)");
  const x = g.sc.r - g.gutter / 2, y = g.box.b - 4;
  assert.equal(await page.eval<boolean>(`document.elementFromPoint(${x}, ${y}) === document.querySelector(".studio-grid")`), true, "the scrollbar beside the box belongs to the thread, not the box's layer");
  await scrollTo(page, "0");
  await page.clickAt(x, y);
  // (the page glides there: waited until it stands still, or the glide's last step pulls the thread back up after the
  // next jump to the end)
  await page.waitFor(`(() => { const top = document.querySelector(".studio-grid").scrollTop, was = (window.__still ??= { top: -1, at: 0 });
    if (top !== was.top) { was.top = top; was.at = performance.now(); }
    return top > 0 && performance.now() - was.at > 500; })()`, "a click on the scrollbar's track beside the box pages the thread", 10_000);
  // b. the box grows (several lines typed) while the reader is at the end: the end stays in view, clear of the box
  await scrollTo(page, "1e9");
  const before = (await geo(page)).box.h;
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Notch the board.\nKeep the shelf at 45.\nAdd a cleat at the corner.\nUse the 3 inch screws.\nOrder one more sheet.");
  await page.waitFor(`document.querySelector(".crew-composer > .composer-box").getBoundingClientRect().height > ${before + 30}`, "the box grows with the lines typed");
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "the thread stays pinned to the end after the box grew", 5_000);
  await page.settle();
  g = await geo(page);
  assert.ok(g.gap <= 2, `still at the end after the box grew (${g.gap}px from it)`);
  assert.ok(g.last.b <= g.box.t, `the last message (${g.last.b}) still ends above the taller box (${g.box.t})`);
  assert.equal(await page.eval(`window.__roLoops`), 0, "no ResizeObserver loop as the chat opened (a scrollbar came) and the box grew");
  assert.deepEqual(page.errors, []);
});

test("b. a chat that lives elsewhere: its working line ends above the read-only banner", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-discord");
  await page.waitFor(`document.querySelector(".crew-composer > .banner")`, "the read-only banner");
  // (a reply with nothing written yet whose open steps show the one under way says it there, not on a second line)
  const WORKING = `".crew-working, .crew-following, .chat-steps .cs-step.going"`;
  await page.waitFor(`document.querySelector(${WORKING})`, "the working line of a turn still going on Discord");
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "at the end");
  const g = await geo(page);
  const line = await page.eval<number>(`Math.max(...[...document.querySelectorAll(${WORKING})].map((e) => e.getBoundingClientRect().bottom))`);
  assert.ok(line <= g.box.t && g.last.b <= g.box.t, `the working line (${line}) and the last turn (${g.last.b}) end above the banner (${g.box.t})`);
  assert.ok(Math.abs(g.sc.b - g.host.b) <= 1, "the scroll area reaches the bottom of the pane");
  await shot(page, "desktop-dark-readonly");
  assert.deepEqual(page.errors, []);
});

test("c. scrolled up: the button shows, solid, clear of the reading column's text, under the / list; pressed, it lands at the end", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-plan");
  assert.equal(await page.eval(`!!document.querySelector(".chat-jump")`), false, "no button at the end");
  // scrolled so a long reply, its table and its code pass behind the box
  await scrollTo(page, `(() => { const t = [...document.querySelectorAll(".crew-thread .md table")].at(-1); const sc = document.querySelector(".studio-grid"); return sc.scrollTop + t.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 160; })()`);
  await page.waitFor(JUMP, "Jump to the latest");
  const g = await geo(page);
  assert.ok(g.jumpLook && opaque(g.jumpLook.bg), `the button is solid (${g.jumpLook?.bg})`);
  assert.ok(g.jumpLook!.border >= 1, "the button has a border");
  assert.equal(await page.eval(`document.querySelector(".chat-jump").getAttribute("aria-label")`), "Jump to the latest");
  assert.equal(await page.eval(`document.querySelector(".chat-jump").title`), "Jump to the latest");
  // a wide window has room right of the box: the button sits 12px beside it, level with its bottom, off the column
  assert.equal(await page.eval(`document.querySelector(".chat-float-host").dataset.jump`), "side");
  const column = await page.eval<number>(`document.querySelector(".crew-thread").getBoundingClientRect().right`);
  assert.ok(g.jump!.l >= column, `the button (${g.jump!.l}) is clear of the message column (${column})`);
  assert.ok(Math.abs(g.jump!.l - g.box.r - 12) <= 1, `12px right of the box (${g.jump!.l} vs ${g.box.r})`);
  assert.ok(Math.abs(g.jump!.b - g.box.b) <= 1, `level with the box's bottom (${g.jump!.b} vs ${g.box.b})`);
  const hits = await page.eval<string[]>(`(() => {
    const j = document.querySelector(".chat-jump").getBoundingClientRect();
    return [...document.querySelectorAll(".crew-thread .md p, .crew-thread .md li, .crew-thread .md h2, .crew-thread .md h3, .crew-thread .crew-bubble, .crew-thread .crew-note")]
      .flatMap((el) => [...el.getClientRects()].map((r) => ({ el, r })))
      .filter(({ r }) => r.left < j.right && r.right > j.left && r.top < j.bottom && r.bottom > j.top).map(({ el }) => el.textContent.slice(0, 40));
  })()`);
  assert.deepEqual(hits, [], "the button covers none of the reading column's text");
  await shot(page, "desktop-dark-scrolled");
  await shot(page, "desktop-light-scrolled", "light");
  // the / list: the button steps aside while it's open
  await page.fill(`document.querySelector(".crew-composer textarea")`, "/");
  await page.waitFor(`document.querySelector(".crew-slash")`, "the / list");
  assert.equal(await page.eval(`!!document.querySelector(".chat-jump")`), false, "no button over the / list");
  await shot(page, "desktop-dark-slash");
  await shot(page, "desktop-light-slash", "light");
  // the list pops out over the box: nothing of the box (its shadow included) is drawn over the list's bottom row
  const slash = await page.eval<{ gap: number; over: boolean }>(`(() => { const l = document.querySelector(".crew-slash"), b = document.querySelector(".crew-composer > .composer-box").getBoundingClientRect(), r = l.getBoundingClientRect(); const top = document.elementFromPoint(r.left + 30, r.bottom - 3); return { gap: b.top - r.bottom, over: l.contains(top) }; })()`);
  assert.ok(slash.gap >= 7 && slash.gap <= 9, `the list sits about 8px over the box (${slash.gap})`);
  assert.equal(slash.over, true, "the list's bottom row is on top"); 
  await page.fill(`document.querySelector(".crew-composer textarea")`, "");
  await page.waitFor(JUMP, "the button back once the list closes");
  // pressed from the keyboard: at the end, the button gone (out of the tab order with it), and the focus on the
  // conversation rather than lost
  await page.eval(`document.querySelector(".chat-jump").focus()`);
  await page.press("Enter");
  await page.waitFor(`!document.querySelector(".chat-jump")`, "the button goes away");
  const after = await geo(page);
  assert.ok(after.gap <= 2, `at the end (${after.gap}px from it)`);
  assert.ok(after.last.b <= after.box.t, "the last message clears the box");
  assert.equal(await page.eval(`document.activeElement === document.querySelector(".studio-grid")`), true, "the focus lands on the conversation");
  // and with the mouse
  await scrollTo(page, "300");
  await page.waitFor(JUMP, "the button again");
  const j = (await geo(page)).jump!;
  await page.clickAt(j.l + j.w / 2, j.t + j.h / 2);
  await page.waitFor(`!document.querySelector(".chat-jump")`, "the button goes away");
  assert.ok((await geo(page)).gap <= 2, "at the end");
  assert.deepEqual(page.errors, []);
});

test("c. a narrow desktop window: no room beside the box, so the button sits over its right end", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-plan", NARROW);
  await scrollTo(page, `(() => { const t = [...document.querySelectorAll(".crew-thread .md table")].at(-1); const sc = document.querySelector(".studio-grid"); return sc.scrollTop + t.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 160; })()`);
  await page.waitFor(JUMP, "Jump to the latest");
  const g = await geo(page);
  assert.equal(await page.eval(`document.querySelector(".chat-float-host").dataset.jump`), "above");
  assert.ok(g.jump!.b <= g.box.t && g.jump!.b >= g.box.t - 12, `just above the box (${g.jump!.b} vs ${g.box.t})`);
  assert.ok(Math.abs(g.jump!.r - g.box.r) <= 1, `at its right end (${g.jump!.r} vs ${g.box.r})`);
  await shot(page, "desktop-narrow-dark-scrolled");
  assert.deepEqual(page.errors, []);
});

test("d, e. a reply streaming while scrolled up stays put and marks the button; at the end it's followed; sending goes to the end", { skip: SKIP, timeout: 180_000 }, async () => {
  const page = await openChat("shelf-stream");
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Recheck the middle shelf load.");
  await page.press("Enter");
  await page.waitFor(`/Checking the shelf plan now/.test(document.querySelector(".crew-thread").textContent)`, "the reply starts", 20_000);
  const res = await streamOf("shelf-stream");
  await scrollTo(page, "200");
  await page.waitFor(JUMP, "Jump to the latest");
  const top = (await geo(page)).top;
  assert.equal((await geo(page)).jumpNew, false, "no mark before anything new came");
  sse(res, "assistant.delta", { delta: " The middle shelf carries forty pounds a foot, which the ledgers hold with room to spare. " + "More words for the stream. ".repeat(40) + "MARK-ONE" });
  await page.waitFor(`/MARK-ONE/.test(document.querySelector(".crew-thread").textContent)`, "the new words");
  await page.settle();
  let g = await geo(page);
  assert.ok(Math.abs(g.top - top) <= 1, `the chat stayed where the reader left it (${g.top} vs ${top})`);
  assert.equal(g.jumpNew, true, "the button is marked: something new below");
  assert.equal(await page.eval(`document.querySelector(".chat-jump").getAttribute("aria-label")`), "Jump to the latest, new messages below");
  await shot(page, "desktop-dark-new-mark");
  await shot(page, "desktop-light-new-mark", "light");
  // back to the end with the button: the mark clears, and the stream is followed from there
  await page.clickAt(g.jump!.l + g.jump!.w / 2, g.jump!.t + g.jump!.h / 2);
  await page.waitFor(`!document.querySelector(".chat-jump")`, "at the end");
  sse(res, "assistant.delta", { delta: " " + "Following along at the end. ".repeat(60) + "MARK-TWO" });
  await page.waitFor(`/MARK-TWO/.test(document.querySelector(".crew-thread").textContent)`, "more words");
  await page.settle();
  g = await geo(page);
  assert.ok(g.gap <= 2, `the stream is followed at the end (${g.gap}px from it)`);
  const working = await page.eval<number>(`document.querySelector(".crew-working").getBoundingClientRect().bottom`);
  assert.ok(working <= g.box.t, `the working line (${working}) ends above the box (${g.box.t})`);
  assert.equal(g.jump, null, "no button at the end");
  assert.deepEqual(page.errors, []);

  // e. a message sent from scrolled up goes to the end
  // (the reply's first words are held back: the end is checked as soon as the outgoing turn shows, before any reply)
  holdFirst.add("shelf-send");
  const p2 = await openChat("shelf-send");
  await scrollTo(p2, "0");
  await p2.waitFor(JUMP, "scrolled up");
  await p2.fill(`document.querySelector(".crew-composer textarea")`, "Which screws for the cleat?");
  await p2.press("Enter");
  await p2.waitFor(`[...document.querySelectorAll(".crew-bubble")].some((b) => b.textContent.includes("Which screws for the cleat?"))`, "the message on screen");
  await p2.settle();
  const g2 = await geo(p2);
  assert.ok(g2.gap <= 2, `sending went to the end (${g2.gap}px from it)`);
  assert.ok(g2.last.b <= g2.box.t, "the newest turn clears the box");
  assert.equal(g2.jump, null, "no button after sending");
  assert.equal(await p2.eval(`/Checking the shelf plan now/.test(document.querySelector(".crew-thread").textContent)`), false, "(no reply yet)");
  sse(await streamOf("shelf-send"), "assistant.delta", { delta: "Checking the shelf plan now." });
  await p2.waitFor(`/Checking the shelf plan now/.test(document.querySelector(".crew-thread").textContent)`, "the reply starts", 20_000);
  await p2.settle();
  assert.ok((await geo(p2)).gap <= 2, "the reply is followed at the end");
  assert.deepEqual(p2.errors, []);
});

test("g. a phone: the last message clears the box, the button is at least 44px", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-plan", PHONE, true);
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "at the end");
  let g = await geo(page);
  assert.ok(g.last.b <= g.box.t, `the last message (${g.last.b}) ends above the box (${g.box.t})`);
  assert.ok(Math.abs(g.sc.b - g.host.b) <= 1, "the scroll area reaches the bottom of the pane");
  assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), "nothing off the side");
  await shot(page, "phone-dark-end");
  await scrollTo(page, `(() => { const t = [...document.querySelectorAll(".crew-thread .md table")].at(-1); const sc = document.querySelector(".studio-grid"); return sc.scrollTop + t.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom + 120; })()`);
  await page.waitFor(JUMP, "Jump to the latest");
  g = await geo(page);
  assert.ok(g.jump!.w >= 44 && g.jump!.h >= 44, `the button is a finger's size (${g.jump!.w}×${g.jump!.h})`);
  assert.ok(g.jump!.r <= g.box.r + 1 && g.jump!.b <= g.box.t, "at the right, above the box");
  await shot(page, "phone-dark-scrolled");
  await shot(page, "phone-light-scrolled", "light");
  await page.tap(`document.querySelector(".chat-jump")`);
  await page.waitFor(`!document.querySelector(".chat-jump")`, "at the end");
  assert.ok((await geo(page)).gap <= 2, "the tap went to the end");
  assert.deepEqual(page.errors, []);
});

test("h. Rooms: the box floats the same way, with the same button", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage(DESKTOP);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=chat`);
  const room = `document.querySelector('.crew-list button.chat-row[title^="Shelf build:"]')`;
  await page.waitFor(room, "the room in the side list", 20_000);
  await page.click(room, "the room");
  await page.waitFor(`document.querySelectorAll(".room-msg").length >= 8`, "the room's messages", 20_000);
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "at the end");
  await page.settle();
  await shot(page, "rooms-dark-end");
  const rg = () => page.eval<Geo>(GEO(".composer", ".room-log > *"));
  let g = await rg();
  assert.ok(Math.abs(g.sc.b - g.host.b) <= 1, "the room's scroll area reaches the bottom of the pane");
  const log = await page.eval<{ l: number; r: number }>(`(() => { const r = document.querySelector(".room-log").getBoundingClientRect(); return { l: r.left, r: r.right }; })()`);
  assert.ok(Math.abs(g.box.l - log.l) <= 1 && Math.abs(g.box.r - log.r) <= 1, `the box shares the room's message column (${g.box.l}–${g.box.r} vs ${log.l}–${log.r})`);
  assert.ok(g.last.b <= g.box.t, `the last message (${g.last.b}) ends above the box (${g.box.t})`);
  // the keyboard's way in: Tab from whatever comes before the thread reaches the thread itself, with its focus ring
  // (the room's code block has a Copy button inside, which Tab would otherwise go to first)
  await page.eval(`(() => { const sc = document.querySelector(".studio-grid"); [...document.querySelectorAll("button, a[href], input, select, textarea, [tabindex]")].filter((e) => e !== sc && !sc.contains(e) && e.tabIndex >= 0 && e.getClientRects().length && (e.compareDocumentPosition(sc) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1).focus(); })()`);
  await page.press("Tab");
  assert.equal(await page.eval(`document.activeElement === document.querySelector(".studio-grid")`), true, "Tab reaches the room's thread");
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".studio-grid")).outlineStyle`), "solid", "its focus ring shows for the keyboard");
  const said = await page.eval<{ x: number; y: number }>(`(() => { const r = [...document.querySelectorAll(".room-msg")].at(-1).getBoundingClientRect(); return { x: r.left + 40, y: r.top + 8 }; })()`);
  await page.eval(`document.activeElement.blur()`); // (a click on the thread while it has the focus already keeps the ring it had)
  await page.clickAt(said.x, said.y);
  assert.equal(await page.eval(`document.activeElement === document.querySelector(".studio-grid")`), true, "(the click focused the thread)");
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".studio-grid")).outlineStyle`), "none", "a click in the thread shows no ring");
  await scrollTo(page, "400");
  await page.waitFor(JUMP, "Jump to the latest");
  g = await rg();
  assert.ok(g.jumpLook && opaque(g.jumpLook.bg), "solid");
  assert.ok(g.jump!.l >= log.r && Math.abs(g.jump!.b - g.box.b) <= 1, "beside the box, off the room's column");
  await shot(page, "rooms-dark-scrolled");
  await page.click(`document.querySelector(".chat-jump")`, "the button");
  await page.waitFor(`!document.querySelector(".chat-jump")`, "at the end");
  assert.ok((await rg()).gap <= 2, "at the end");
  assert.deepEqual(page.errors, []);
});

// the room, opened from the Crew side list
async function openRoom(page: Page) {
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=chat`);
  const room = `document.querySelector('.crew-list button.chat-row[title^="Shelf build:"]')`;
  await page.waitFor(room, "the room in the side list", 20_000);
  await page.click(room, "the room");
  await page.waitFor(`document.querySelectorAll(".room-msg").length >= 8`, "the room's messages", 20_000);
}

test("i. the thread growing by itself (a tool's details opened) keeps the end in view; scrolled up, it's no news", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-tools");
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "at the end");
  // the reply's steps are folded under its head line: open them (the end is followed), then the step's own details
  await page.eval(`[...document.querySelectorAll(".chat-steps .cs-head")].at(-1).click()`);
  await page.waitFor(`document.querySelectorAll(".chat-steps .cs-step").length === 1`, "the reply's step shows");
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "still at the end");
  const step = `[...document.querySelectorAll(".chat-steps .cs-step > button.cs-row")].at(-1)`;
  const tall = await page.eval<number>(`document.querySelector(".crew-thread").offsetHeight`);
  const press = () => page.eval(`${step}.click()`); // (not page.click: that scrolls the row into view first)
  await press();
  await page.waitFor(`document.querySelector(".crew-thread").offsetHeight > ${tall + 100}`, "the tool's details open");
  await page.settle();
  let g = await geo(page);
  assert.ok(g.gap <= 2, `still at the end after the thread grew (${g.gap}px from it)`);
  assert.ok(g.last.b <= g.box.t, `the last line (${g.last.b}) clears the box (${g.box.t})`);
  assert.equal(g.jump, null, "no button");
  // closed again, scrolled up a little, then opened: the reader stays put, the button shows, and there's no "new" mark
  await press();
  await page.waitFor(`document.querySelector(".crew-thread").offsetHeight < ${tall + 50}`, "the details closed");
  await scrollTo(page, "document.querySelector('.studio-grid').scrollTop - 120");
  await page.waitFor(JUMP, "scrolled up");
  const top = (await geo(page)).top;
  await press();
  await page.waitFor(`document.querySelector(".crew-thread").offsetHeight > ${tall + 100}`, "the details open");
  await page.settle();
  g = await geo(page);
  assert.ok(Math.abs(g.top - top) <= 1, "the reader stayed where they were");
  assert.ok(g.jump && !g.jumpNew, "the button shows, with no new-below mark: nothing new was said");
  assert.deepEqual(page.errors, []);
});

// The browser reports a move to the end a frame after it's made. A thread that grew again in between (a table, a picture
// or a live page arriving late as a chat opens) made that report read "a long way from the end", as if the reader had
// scrolled up: the chat stopped following, and stayed short of its end with the button showing. Seen on a busy machine
// opening a chat on a phone (the whole suite, 2026-12-06). Here the second growth is made to land in exactly that gap.
test("n. the thread growing again before the browser reports the move to the end: still at the end, no button", { skip: SKIP, timeout: 120_000 }, async () => {
  for (const [size, phone] of [[DESKTOP, false], [PHONE, true]] as const) {
    const page = await openChat("shelf-plan", size, phone);
    await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "at the end");
    // the thread grows 60 (the chat follows it: its own move to the end), and, as soon as that frame is done and before
    // the next one reports the move, 300 more
    await page.eval(`(() => {
      const thread = document.querySelector(".crew-thread"), last = [...thread.querySelectorAll(".crew-turn")].at(-1);
      let step = 0;
      // (the first call is the observer starting; the second is the 60 arriving, after the chat's own observer followed it)
      const ro = new ResizeObserver(() => {
        if (step === 0) requestAnimationFrame(() => { last.style.paddingBottom = "60px"; });
        else if (step === 1) { ro.disconnect(); setTimeout(() => { last.style.paddingBottom = "360px"; }, 0); }
        step++;
      });
      ro.observe(thread);
      return true;
    })()`);
    await page.waitFor(`[...document.querySelectorAll(".crew-thread .crew-turn")].at(-1).style.paddingBottom === "360px"`, "the thread grew twice");
    await page.settle(); await page.settle();
    const g = await geo(page);
    assert.ok(g.gap <= 2, `${phone ? "a phone" : "a desktop"}: still at the end (${g.gap}px from it)`);
    assert.equal(g.jump, null, `${phone ? "a phone" : "a desktop"}: no button`);
    assert.deepEqual(page.errors, []);
  }
});

test("j. a queued message as the last row: the reply streaming above it marks the button, and is followed at the end", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-queue");
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Start with the ledgers.");
  await page.press("Enter");
  const res = await streamOf("shelf-queue");
  await page.waitFor(`/Checking the shelf plan now/.test(document.querySelector(".crew-thread").textContent)`, "the reply starts", 20_000);
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Then the boards.");
  await page.press("Enter");
  await page.waitFor(`/queued/.test([...document.querySelectorAll(".crew-turn")].at(-1).textContent)`, "the queued message as the last row");
  // at the end: the reply grows above the queued row, and the end is followed
  sse(res, "assistant.delta", { delta: " " + "Ledgers first, every stud. ".repeat(50) + "MARK-Q1" });
  await page.waitFor(`/MARK-Q1/.test(document.querySelector(".crew-thread").textContent)`, "the words");
  await page.settle();
  assert.ok((await geo(page)).gap <= 2, "followed at the end");
  // scrolled up: more words above the queued row mark the button
  await scrollTo(page, "200");
  await page.waitFor(JUMP, "scrolled up");
  assert.equal((await geo(page)).jumpNew, false, "no mark yet");
  sse(res, "assistant.delta", { delta: " " + "Then the boards, one sheet at a time. ".repeat(10) + "MARK-Q2" });
  await page.waitFor(`/MARK-Q2/.test(document.querySelector(".crew-thread").textContent)`, "more words");
  await page.settle();
  assert.equal((await geo(page)).jumpNew, true, "the button is marked: the reply above the queued message changed");
  assert.deepEqual(page.errors, []);
});

test("k. Find in a conversation: a match behind the box isn't on screen; stepping to it brings it above the box", { skip: SKIP, timeout: 180_000 }, async () => {
  const page = await chrome!.newPage(DESKTOP);
  // the room's refresh can be held back by the test (window.__hold: the words its newest message gains), fetched, then
  // let go at the moment the test picks (window.__release); later refreshes keep the words
  await page.init(`(() => {
    const f = window.fetch; window.__hold = null; window.__held = []; let extra = "";
    const grow = async (res, more) => { if (!more) return res; const j = await res.json(); j.messages[j.messages.length - 1].text += more; return new Response(JSON.stringify(j), { status: res.status, headers: { "content-type": "application/json" } }); };
    window.fetch = async (u, o) => {
      if (!String(u).split("?")[0].endsWith("/os/api/rooms/shelf-room") || (o?.method && o.method !== "GET")) return f(u, o);
      if (!window.__hold) return grow(await f(u, o), extra);
      const more = window.__hold, ready = await grow(await f(u, o), more);
      await new Promise((r) => window.__held.push(r));
      extra = more;
      return ready;
    };
    window.__release = () => { window.__hold = null; window.__held.splice(0).forEach((r) => r()); };
  })()`);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=search`);
  await page.waitFor(`document.querySelector(".cs-q input")`, "Crew search", 20_000);
  // (the index is built from the room files as the OS starts; a search before that's done finds nothing yet)
  await page.fill(`document.querySelector(".cs-q input")`, "lumber");
  await page.waitFor(`[...document.querySelectorAll(".cs-res")].some((r) => /Shelf build/.test(r.textContent))`, "the room in the results", 60_000);
  await page.click(`[...document.querySelectorAll(".cs-res")].find((r) => /Shelf build/.test(r.textContent))`, "the room's result");
  await page.waitFor(`[...document.querySelectorAll(".cs-read button")].find((b) => b.textContent.trim() === "Open room")`, "Open room", 20_000);
  await page.click(`[...document.querySelectorAll(".cs-read button")].find((b) => b.textContent.trim() === "Open room")`, "Open room");
  await page.waitFor(`document.querySelectorAll(".room-msg").length >= 8 && document.querySelector('input[aria-label="Find in this chat"]')`, "the room with its find bar", 20_000);
  await page.waitFor(`typeof Highlight !== "undefined" && CSS.highlights.get("crew-hit")?.size >= 3`, "the matches highlighted");
  // the matches in page order; the current one is stepped to the second to last
  const RANGES = `[...CSS.highlights.get("crew-hit")].sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b))`;
  const count = await page.eval<number>(`${RANGES}.length`);
  const at = () => page.eval<number>(`(() => { const now = [...CSS.highlights.get("crew-hit-now")][0]; return ${RANGES}.findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, now) === 0); })()`);
  const next = `document.querySelector('.cs-find button[title^="Next match"]')`;
  const AT = `(() => { const now = [...CSS.highlights.get("crew-hit-now")][0]; return ${RANGES}.findIndex((r) => r.compareBoundaryPoints(Range.START_TO_START, now) === 0); })()`;
  while ((await at()) < count - 2) { const was = await at(); await page.click(next, "Next match"); await page.waitValue(AT, was + 1, "the next match"); }
  // the last match placed just behind the box's top edge: inside the scroller, under the box
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); let t = sc.scrollTop; return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(sc.scrollTop === t)))); })()`, "the find bar's own scroll has settled");
  await scrollTo(page, `(() => { const sc = document.querySelector(".studio-grid"), last = ${RANGES}.at(-1).getBoundingClientRect(), box = document.querySelector(".chat-float > .composer-box").getBoundingClientRect(); return sc.scrollTop + last.top - (box.top + 20); })()`);
  const behind = await page.eval<boolean>(`(() => { const last = ${RANGES}.at(-1).getBoundingClientRect(), box = document.querySelector(".chat-float > .composer-box").getBoundingClientRect(), sc = document.querySelector(".studio-grid").getBoundingClientRect(); return last.top > box.top && last.bottom < sc.bottom - 48; })()`);
  assert.equal(behind, true, "(set up: the last match sits behind the box, inside the scroller)");
  await page.click(next, "Next match");
  await page.waitFor(`(() => { const last = ${RANGES}.at(-1).getBoundingClientRect(), box = document.querySelector(".chat-float > .composer-box").getBoundingClientRect(); return last.bottom <= box.top; })()`, "the match brought above the box", 5_000);

  const FIND = `document.querySelector('input[aria-label="Find in this chat"]')`;
  const rg = () => page.eval<Geo>(GEO(".composer", ".room-log > *"));
  await scrollTo(page, "1e9");
  await page.waitFor(`!document.querySelector(".chat-jump")`, "at the end");
  // a match already in view: Find moves nothing, and the room's next words are still followed at the end
  await page.eval(`window.__hold = " EXTRA-ONE " + "More from the yard about the sheets and the cleats. ".repeat(12)`);
  await page.waitFor(`window.__held.length > 0`, "the room's next refresh, held", 20_000);
  await page.fill(FIND, `"Dale at the counter"`);
  await page.waitFor(`CSS.highlights.get("crew-hit")?.size === 1 && CSS.highlights.get("crew-hit-now")?.size === 1`, "the one match, current");
  await page.settle(); await page.settle(); // (Find's reveal runs on the next frame)
  let g = await rg();
  assert.ok(g.gap <= 2 && !g.jump, `a match already in view: nothing moved (${g.gap}px from the end), no button`);
  await page.eval(`window.__release()`);
  await page.waitFor(`/EXTRA-ONE/.test(document.querySelector(".room-log").textContent)`, "the room's new words");
  await page.settle();
  g = await rg();
  assert.ok(g.gap <= 2, `the new words are followed at the end (${g.gap}px from it)`);
  assert.equal(g.jump, null, "no button");
  // a jump to a match far up, and the room's next words let in the moment it scrolls: the view stays on the match
  await page.eval(`window.__hold = " EXTRA-TWO " + "Still more from the yard about the sheets and the cleats. ".repeat(12)`);
  await page.waitFor(`window.__held.length > 0`, "the room's next refresh, held", 20_000);
  await page.eval(`document.querySelector(".studio-grid").addEventListener("scroll", () => window.__release(), { once: true })`);
  await page.fill(FIND, "lumber");
  await page.waitFor(`/EXTRA-TWO/.test(document.querySelector(".room-log").textContent)`, "the room's new words, right after the jump");
  await page.settle(); await page.settle();
  const onIt = await page.eval<boolean>(`(() => { const m = [...CSS.highlights.get("crew-hit-now")][0].getBoundingClientRect(), sc = document.querySelector(".studio-grid").getBoundingClientRect(), box = document.querySelector(".chat-float > .composer-box").getBoundingClientRect(); return m.top >= sc.top && m.bottom <= box.top; })()`);
  assert.equal(onIt, true, "the view stayed on the match");
  g = await rg();
  assert.ok(g.gap > 32 && g.jumpNew, `away from the end (${g.gap}px), the button marked: something new below`);
  assert.deepEqual(page.errors, []);
});

test("l. Rooms after a failed refresh: the error screen, then the room again, and the button still works", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage(DESKTOP);
  // the room's own refresh can be made to fail from the test (the page's fetch, refused for that one address)
  await page.init(`(() => { const f = window.fetch; window.__failRoom = false; window.fetch = (u, o) => (window.__failRoom && String(u).includes("/os/api/rooms/shelf-room") ? Promise.reject(new TypeError("offline")) : f(u, o)); })()`);
  await openRoom(page);
  await page.eval(`window.__failRoom = true`);
  await page.waitFor(`!document.querySelector(".room-log")`, "the error screen", 20_000);
  await page.eval(`window.__failRoom = false`);
  await page.waitFor(`document.querySelectorAll(".room-msg").length >= 8`, "the room again", 20_000);
  await page.waitFor(`(() => { const sc = document.querySelector(".studio-grid"); return sc.scrollHeight - sc.scrollTop - sc.clientHeight <= 2; })()`, "back at the end");
  await scrollTo(page, "300");
  await page.waitFor(JUMP, "Jump to the latest after the room came back");
  await page.click(`document.querySelector(".chat-jump")`, "the button");
  await page.waitFor(`!document.querySelector(".chat-jump")`, "at the end");
  assert.deepEqual(page.errors, []);
});

test("m. a mark goes once the reader is back at the end by any way (the box shrinking), and doesn't come back", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("shelf-mark");
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Recheck the cleats.");
  await page.press("Enter");
  const res = await streamOf("shelf-mark");
  await page.waitFor(`/Checking the shelf plan now/.test(document.querySelector(".crew-thread").textContent)`, "the reply starts", 20_000);
  // a tall draft in the box, at the end
  const before = (await geo(page)).box.h;
  await page.fill(`document.querySelector(".crew-composer textarea")`, "Cleats first.\nThen the ledgers.\nThen the boards.\nThen the screws.\nThen the bins.\nThen sweep up.");
  await page.waitFor(`document.querySelector(".crew-composer > .composer-box").getBoundingClientRect().height > ${before + 60}`, "the box grows with the lines typed");
  await page.settle();
  assert.ok((await geo(page)).gap <= 2, "at the end");
  // a little way up, then new words: the button, marked
  // (a few words only: the box's shrink below must be more than how far up the reader is)
  await scrollTo(page, "document.querySelector('.studio-grid').scrollTop - 45");
  await page.waitFor(JUMP, "scrolled up a little");
  sse(res, "assistant.delta", { delta: " MARK-M1" });
  await page.waitFor(`/MARK-M1/.test(document.querySelector(".crew-thread").textContent)`, "the new words");
  await page.settle();
  assert.equal((await geo(page)).jumpNew, true, "marked");
  // the draft cleared: the box shrinks, the thread's end comes to the reader, and the button and its mark go
  await page.fill(`document.querySelector(".crew-composer textarea")`, "");
  await page.waitFor(`!document.querySelector(".chat-jump")`, "back at the end as the box shrank");
  // scrolled up again: the button, with no mark (nothing new since they were at the end)
  await scrollTo(page, "document.querySelector('.studio-grid').scrollTop - 200");
  await page.waitFor(JUMP, "scrolled up again");
  assert.equal((await geo(page)).jumpNew, false, "no old mark");
  assert.deepEqual(page.errors, []);
});
