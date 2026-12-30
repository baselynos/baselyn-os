// Crew chat follow-ups after the look pass (src/views/comms.tsx), in a real browser on a throwaway OS with a stand-in
// Hermes:
//   1. the chat box sits in the message column: its left and right edges match the thread's (to 1px) on a desktop
//      window, the thread's scrollbar allowed for; a phone keeps the box exactly where it was
//   2. back in a chat whose reply this page is still streaming: one working line, its timer running on, and the live
//      reply picked back up (new words, Stop) instead of two lines at once
//   3. code blocks: the fence's language named in the header strip, the code coloured, and a hostile fence inert
//   4. a streaming chat keeps its own transcript: /new and back, a queued message that goes while the chat is loading,
//      and a Steer or an approval confirmed after another chat was opened each land in the chat they came from
//   5. colouring: done once a block has stopped changing, never flickering back to plain while a reply streams, too-big
//      blocks left plain, and a fence named "constructor" spoiling nothing after it
//   6. the look: the calmer code accent on dark, the light code surfaces, keys apart from strings, the following line
//   7. read aloud: a reply that ends after Crew was left is never spoken
//   8. the queue: one per chat, through the moment one reply ends and the next message goes. A Cancel pressed then wins
//      (nothing is sent), opening the chat again then keeps the rest of the queue and its Cancel on screen, and a reply
//      whose live view dropped is waited out before the next message goes
//   9. a history read that lands late (after the queued turn it was overtaken by has finished) is merged, never laid
//      over what the chat has shown since
//  10. /clear while a reply is streaming: the reply keeps coming
//  11. what comes back after another chat or agent was opened goes to the chat it was asked in: a reasoning pick, a fork
// Ordering in 4, 8, 9 and 11 is held with gates in the page itself (HEAR, below): the page's own fetch of a history read, a
// Steer or an approval answer has already been answered by the local OS, and its answer is held there, before the chat's
// code hears it, until the test lets it go. Not with sleeps.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { forwardInput } from "../src/lib/outside-material.ts";
import { SILENT } from "../src/lib/speech.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess;
const t0 = Math.floor(Date.now() / 1000) - 3600;
const now = () => Date.now() / 1000;
const streams = new Set<ServerResponse>();
const bySid = new Map<string, ServerResponse>(); // each chat's own stream, newest
let runs = 0;
const touched = new Map<string, number>(); // a chat's newest activity: one just written to tops the side list
// the stand-in voice service: every piece it's asked to read
const spoken: string[] = [];
let tts: Server;

const FENCES = [
  "Here are the checks I ran, one block per language:",
  "", "```bash", "# disk use on the NAS", "df -h /mnt/nas | tail -n 1", "echo \"done\" && exit 0", "```",
  "", "```json", "{ \"share\": \"Media\", \"free_gb\": 412, \"ok\": true }", "```",
  "", "```python", "def free(total, used):", "    return total - used  # in GB", "print(free(4000, 3588))", "```",
  "", "```ts", "const free = (total: number, used: number): number => total - used;", "```",
  "", "```", "plain text with no language at all", "```",
].join("\n");
const HOSTILE = [
  "And a few odd ones:",
  "", "```<script>window.__pwned=1</script>", "fenced with a script tag for a language", "```",
  "", "```js\" onmouseover=\"window.__pwned=2", "const a = 1;", "```",
  "", "```py{color:red}", "x = 1", "```",
  "", "```javascript", "const s = \"</span><img src=x onerror=window.__pwned=3>\"; // </code></pre><script>window.__pwned=4</script>", "```",
].join("\n");
const HOSTILE_TEXT = "const s = \"</span><img src=x onerror=window.__pwned=3>\"; // </code></pre><script>window.__pwned=4</script>";

// fences named after what every object has, each followed by one that colours: none of them may spoil the next
const ODD = ["Odd names:", "", "```constructor", "x = 1", "```", "", "```bash", "echo after-constructor", "```",
  "", "```toString", "y = 2", "```", "", "```python", "def after_tostring(): return 1", "```",
  "", "```hasOwnProperty", "z = 3", "```", "", "```json", "{ \"after\": \"hasOwnProperty\" }", "```"].join("\n");
// too big to colour: 2,100 lines, and one 60,000-character line; then an ordinary block that still colours
const BIG = ["Big ones:", "", "```python", ...Array.from({ length: 2100 }, (_, i) => `x${i} = ${i}  # line`), "```",
  "", "```bash", `echo ${"a".repeat(60_000)}`, "```", "", "```bash", "echo small", "```"].join("\n");

const history: Record<string, any[]> = {
  "long-chat": Array.from({ length: 8 }, (_, i) => [
    { id: 100 + i * 2, role: "user", content: `Check NAS share ${i + 1} and tell me how much room is left.`, timestamp: t0 + i * 60 },
    { id: 101 + i * 2, role: "assistant", content: i === 7 ? FENCES : `Share ${i + 1} has plenty of room left. Nothing to do this week; the backup ran at 2:00 AM and finished clean.\n\n- Used: ${40 + i}%\n- Snapshots: 14 kept\n- Next check: Monday`, timestamp: t0 + i * 60 + 5 },
  ]).flat(),
  "code-chat": [
    { id: 1, role: "user", content: "Show me the checks.", timestamp: t0 },
    { id: 2, role: "assistant", content: FENCES, timestamp: t0 + 5 },
    { id: 3, role: "user", content: "And the odd ones?", timestamp: t0 + 60 },
    { id: 4, role: "assistant", content: HOSTILE, timestamp: t0 + 65 },
  ],
  "live-chat": [
    { id: 1, role: "user", content: "Morning. Anything I should know?", timestamp: t0 },
    { id: 2, role: "assistant", content: "All quiet overnight.", timestamp: t0 + 5 },
  ],
  "other-chat": [
    { id: 1, role: "user", content: "What's on the calendar today?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Two calls: 10:00 with the bank, 2:30 with Robin.", timestamp: t0 + 5 },
  ],
  // a turn started on Discord or the phone, still going: its newest saved step is a tool call
  "elsewhere-chat": [
    { id: 1, role: "user", content: "Run the weekly report.", timestamp: t0 },
    { id: 2, role: "assistant", content: "", tool_calls: [{ id: "c1", function: { name: "terminal", arguments: "{}" } }], timestamp: now() },
  ],
  "new-a": [
    { id: 1, role: "user", content: "Morning. Anything I should know?", timestamp: t0 },
    { id: 2, role: "assistant", content: "All quiet overnight.", timestamp: t0 + 5 },
  ],
  "queue-a": [
    { id: 1, role: "user", content: "How did the night go?", timestamp: t0 },
    { id: 2, role: "assistant", content: "The night shift finished clean.", timestamp: t0 + 5 },
  ],
  "steer-a": [
    { id: 1, role: "user", content: "Is the NAS healthy?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Healthy as of 6:00 AM.", timestamp: t0 + 5 },
  ],
  "odd-fences": [
    { id: 1, role: "user", content: "Show me odd ones.", timestamp: t0 },
    { id: 2, role: "assistant", content: ODD, timestamp: t0 + 5 },
  ],
  "big-fences": [
    { id: 1, role: "user", content: "Show me the big ones.", timestamp: t0 },
    { id: 2, role: "assistant", content: BIG, timestamp: t0 + 5 },
  ],
  "stream-code": [
    { id: 1, role: "user", content: "Ready?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Ready.", timestamp: t0 + 5 },
  ],
  "follow-a": [
    { id: 1, role: "user", content: "Ready?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Ready.", timestamp: t0 + 5 },
  ],
  "voice-a": [
    { id: 1, role: "user", content: "Ready?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Ready.", timestamp: t0 + 5 },
  ],
  "voice-b": [
    { id: 1, role: "user", content: "Ready?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Ready.", timestamp: t0 + 5 },
  ],
  ...Object.fromEntries(["cancel-a", "back-a", "drop-a", "late-a", "clear-a", "pick-a", "fork-a"].map((id) => [id, [
    { id: 1, role: "user", content: "Morning. Anything I should know?", timestamp: t0 },
    { id: 2, role: "assistant", content: "All quiet overnight.", timestamp: t0 + 5 },
  ]])),
};
const TITLES: Record<string, string> = { "long-chat": "NAS shares", "code-chat": "Code blocks", "live-chat": "Disk check", "other-chat": "Calendar", "elsewhere-chat": "Weekly report",
  "new-a": "Morning check", "queue-a": "Night shift", "steer-a": "NAS health", "odd-fences": "Odd fences", "big-fences": "Big fences", "stream-code": "Streaming code",
  "voice-a": "Voice one", "voice-b": "Voice two", "follow-a": "Following",
  "cancel-a": "Cancel check", "back-a": "Back check", "drop-a": "Drop check", "late-a": "Late history", "clear-a": "Clear check",
  "pick-a": "Reasoning pick", "fork-a": "Fork source" };
// what each chat's runs were asked, and when a run ended, in the order the stand-in Hermes saw them
const events: string[] = [];
// (the OS's chat note in front of a chat's first message here is left out: server/chat-note.ts)
const asked = (sid: string) => (history[sid] ?? []).filter((m) => m.role === "user" && m.id > 50).map((m) => String(m.content).split("[End of chat note]\n\n").at(-1));

// A web forward is bound to the saved user row named by run.started. Mirror just
// these two chats, including the ordinary copies, before announcing a committed ID.
function saveForwardChat(sid: string) {
  if (sid !== "quote-chat" && sid !== "sign-chat") return;
  const db = new DatabaseSync(join(box.dir, "home", ".hermes", "state.db"));
  try {
    // (kept the way Hermes keeps it: a write never fails because the OS happens to be reading)
    db.exec("pragma busy_timeout = 5000; pragma journal_mode = wal;"); // (waiting first: turning WAL on waits its turn too)
    db.exec(`begin immediate;
      create table if not exists sessions(id text primary key, source text, title text, started_at real,
        last_activity_at real, parent_session_id text, end_reason text, message_count integer);
      create table if not exists messages(id integer primary key, session_id text, role text, content text,
        tool_calls text, timestamp real, active integer default 1, compacted integer default 0);`);
    const rows = history[sid];
    db.prepare("insert or replace into sessions values (?, 'api_server', ?, ?, ?, null, null, ?)")
      .run(sid, TITLES[sid], t0, rows.at(-1).timestamp, rows.length);
    db.prepare("delete from messages where session_id=?").run(sid);
    const put = db.prepare("insert into messages(id,session_id,role,content,tool_calls,timestamp) values (?,?,?,?,?,?)");
    for (const m of rows) put.run(m.id, sid, m.role, m.content, m.tool_calls ? JSON.stringify(m.tool_calls) : null, m.timestamp);
    db.exec("commit");
  } finally { db.close(); }
}

const sse = (res: ServerResponse, event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-followups-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const stream = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
    if (req.method === "POST" && stream) {
      const sid = decodeURIComponent(stream[1]);
      bySid.set(sid, res);
      events.push(`stream ${sid}`);
      touched.set(sid, now());
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const input = (() => { try { return String(JSON.parse(body).input ?? ""); } catch { return ""; } })();
        // Hermes saves the owner's message and the first tool call as it goes: a history read now shows a pending reply
        history[sid] = [...(history[sid] ?? []), { id: 50 + ++runs, role: "user", content: input, timestamp: now() },
          { id: 60 + runs, role: "assistant", content: "", tool_calls: [{ id: `t${runs}`, function: { name: "terminal", arguments: "{\"command\":\"df -h\"}" } }], timestamp: now() }];
        saveForwardChat(sid);
        sse(res, "run.started", { run_id: `run-${runs}`, user_message_id: 50 + runs });
        sse(res, "assistant.delta", { delta: "Checking the disks now." });
        sse(res, "tool.started", { tool_name: "terminal", args: { command: "df -h" } });
      });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const beat = setInterval(() => res.write(": keepalive\n\n"), 2000);
      streams.add(res);
      res.on("close", () => { clearInterval(beat); streams.delete(res); if (bySid.get(sid) === res) bySid.delete(sid); });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) return res.end(JSON.stringify({ data: history[decodeURIComponent(msgs[1])] ?? [] }));
    const fork = url.pathname.match(/^\/api\/sessions\/([^/]+)\/fork$/);
    if (req.method === "POST" && fork) { // a copy of the chat, under a new id
      history["fork-copy"] = [...(history[decodeURIComponent(fork[1])] ?? [])];
      TITLES["fork-copy"] = "Fork copy";
      return res.end(JSON.stringify({ session: { id: "fork-copy" } }));
    }
    if (req.method === "POST" && /\/runs\/[^/]+\/stop$/.test(url.pathname)) {
      for (const s of streams) { sse(s, "run.cancelled", {}); s.end(); }
      return res.end("{}");
    }
    if (url.pathname === "/api/sessions" && req.method === "POST") {
      history["draft-retry"] = [];
      TITLES["draft-retry"] = "Draft retry";
      return res.end(JSON.stringify({ session: { id: "draft-retry" } }));
    }
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return res.end(JSON.stringify({ data: Object.keys(history).map((id, i) => ({ id, title: TITLES[id], source: "api_server", started_at: t0 + i, last_activity_at: touched.get(id) ?? t0 + 600 - i }))
        .sort((a, b) => b.last_activity_at - a.last_activity_at) }));
    }
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  const VOICES = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "voice-tts-voices.json"), "utf8"));
  const CLIP = Buffer.concat(Array(15).fill(Buffer.from(SILENT.split(",")[1], "base64")));
  tts = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, device: "cuda", loaded: true }));
    if (req.url === "/voices") return void res.end(JSON.stringify(VOICES));
    let b = "";
    for await (const c of req) b += c;
    if (req.url === "/speak") spoken.push((() => { try { return String(JSON.parse(b).text ?? ""); } catch { return ""; } })());
    res.writeHead(200, { "content-type": "audio/mpeg", "x-voice": "af_heart" });
    res.end(CLIP);
  });
  await new Promise<void>((r) => tts.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => {
    if (SHOTS) c.instance = { ...c.instance, owner: "Sam", product: "Studio OS", brand: "Studio", stock: false };
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24),
    BWOS_SPEECH_URL: `http://127.0.0.1:${(tts.address() as any).port}` });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  for (const s of streams) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  tts?.closeAllConnections?.();
  tts?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

// every tab a test opened is closed after it, and every reply still streaming ended, even when the test failed
const opened = new Set<Page>();
afterEach(async () => {
  for (const p of opened) await p.close().catch(() => {});
  opened.clear();
  for (const s of streams) { sse(s, "run.cancelled", {}); s.end(); }
});
async function openChat(session: string, size: { width: number; height: number }, look: { mobile?: boolean; touch?: boolean; init?: string } = {}) {
  const page = await chrome!.newPage(size, { mobile: look.mobile });
  if (look.touch) await page.touchOnly();
  if (look.init) await page.init(look.init);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  opened.add(page);
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${session}`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await page.waitFor(`document.querySelectorAll(".crew-turn").length >= 2`, "the chat's messages", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`); // sign-in notices
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};

// ── 1. the box in the message column ─────────────────────
type Edges = { l: number; r: number };
const edges = (page: Page) => page.eval<{ thread: Edges; box: Edges; bar: Edges; gutter: number; overflowX: number }>(`(() => {
  const e = (el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left * 10) / 10, r: Math.round(r.right * 10) / 10 }; };
  const sc = document.querySelector(".studio-grid");
  return { thread: e(document.querySelector(".crew-thread")), box: e(document.querySelector(".composer-box")), bar: e(document.querySelector(".composer")),
    gutter: sc.offsetWidth - sc.clientWidth, overflowX: document.documentElement.scrollWidth - innerWidth };
})()`);

test("1. the chat box shares the message column's edges on desktop widths; a phone keeps it where it was", { skip: SKIP, timeout: 300_000 }, async () => {
  const sizes = [
    { name: "desktop-3440", size: { width: 3440, height: 1440 } },
    { name: "desktop-1440", size: { width: 1440, height: 900 } },
    { name: "desktop-1024", size: { width: 1024, height: 768 } },
    { name: "phone-390", size: { width: 390, height: 844 }, look: { mobile: true, touch: true } },
  ];
  const got: Record<string, Awaited<ReturnType<typeof edges>>> = {}, slash: Record<string, number> = {};
  for (const s of sizes) {
    const page = await openChat("long-chat", s.size, s.look);
    await page.eval(`document.querySelector(".studio-grid").scrollTo({ top: 1e9 })`);
    await page.settle();
    got[s.name] = await edges(page);
    await shot(page, `1-box-${s.name}`);
    // the / list opens where the box starts
    await page.fill(`document.querySelector(".composer textarea")`, "/");
    await page.waitFor(`document.querySelector(".crew-slash")`, "the / list");
    slash[s.name] = await page.eval<number>(`Math.round(document.querySelector(".crew-slash").getBoundingClientRect().left * 10) / 10`);
    await page.fill(`document.querySelector(".composer textarea")`, "");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  if (SHOTS) writeFileSync(join(SHOTS, "1-box-edges.json"), JSON.stringify(got, null, 2));
  for (const name of ["desktop-3440", "desktop-1440", "desktop-1024"]) {
    const m = got[name];
    assert.ok(m.gutter > 0, `${name}: the thread scrolls with a scrollbar (the case the box has to allow for)`);
    assert.ok(Math.abs(m.box.l - m.thread.l) <= 1, `${name}: box left ${m.box.l} vs thread left ${m.thread.l}`);
    assert.ok(Math.abs(m.box.r - m.thread.r) <= 1, `${name}: box right ${m.box.r} vs thread right ${m.thread.r}`);
    assert.ok(m.bar.l <= m.thread.l - 10 && m.bar.r >= m.box.r + 10, `${name}: the bar behind the box stays wider than it`);
    assert.ok(m.overflowX <= 0, `${name}: nothing runs off the side`);
    assert.ok(Math.abs(slash[name] - m.box.l) <= 1, `${name}: the / list starts at the box (${slash[name]} vs ${m.box.l})`);
  }
  assert.ok(got["desktop-3440"].thread.r - got["desktop-3440"].thread.l <= 821, "on an ultrawide the column keeps its 820px cap");
  // a phone: the box, the thread and the / list all start at the page's side, 16px in (the thread ends 10px sooner: the
  // scrollbar headless Chrome draws even when it plays a phone)
  assert.deepEqual(got["phone-390"].box, { l: 16, r: 374 }, "the phone's box");
  assert.deepEqual(got["phone-390"].thread, { l: 16, r: 390 - 16 - got["phone-390"].gutter }, "the phone's thread, under the box's edges");
  assert.equal(slash["phone-390"], 16, "the phone's / list starts at the box");
});

// ── 2. back in a chat mid-reply ──────────────────────────
const LINES = `(() => {
  const pending = [...document.querySelectorAll(".crew-reply > .crew-working")].filter((el) => el.querySelector(".dot.working")).map((el) => el.textContent.trim());
  const following = [...document.querySelectorAll(".crew-following")].filter((el) => el.querySelector(".dot.working")).map((el) => el.textContent.trim());
  return { pending, following, all: [...pending, ...following] };
})()`;
type Lines = { pending: string[]; following: string[]; all: string[] };
// the reply's running time is on its steps' head line ("Working for 1 min 4 s · 1 step") once it has steps
const HEAD = `[...document.querySelectorAll(".chat-steps .cs-head")].at(-1)?.textContent.trim() ?? ""`;
const seconds = (line: string) => { const m = line.match(/^Working for (?:(\d+) min )?(\d+) s\b/); return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : null; };
const row = (title: string) => `[...document.querySelectorAll(".crew-list .chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(title)})`;

test("2. back in a chat whose reply this page is streaming: one working line, its timer running on, the live reply picked back up", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await openChat("live-chat", { width: 1440, height: 900 });
  await page.fill(`document.querySelector(".composer textarea")`, "Check the disks please");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await page.waitFor(`${LINES}.all.length === 1`, "one working line while it streams");
  await new Promise((r) => setTimeout(r, 3200));
  const first = await page.eval<Lines>(LINES);
  assert.equal(first.pending.length, 1, `the reply's own line: ${JSON.stringify(first)}`);
  const head1 = await page.eval<string>(HEAD);
  const before = seconds(head1)!;
  assert.ok(before >= 2, `its timer runs: ${head1}`);
  // a message queued behind the reply: it stays on screen with its Cancel
  await page.fill(`document.querySelector(".composer textarea")`, "Then check the backups");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Then check the backups")`, "the queued message");
  await shot(page, "2-live-1-streaming");

  // to another chat while she works; she writes more meanwhile; then back
  await page.click(row("Calendar"), "the Calendar chat");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  for (const s of streams) { sse(s, "assistant.delta", { delta: " While you were away: Backup share is at 34%." }); sse(s, "tool.completed", { tool_name: "terminal", preview: "Filesystem Size Used" }); }
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await page.eval(`document.querySelector(".crew-pane").innerText.includes("While you were away")`), false, "nothing of hers lands in the other chat");
  await page.settle();
  await page.click(row("Disk check"), "back to the Disk check chat");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Check the disks please")`, "the chat again");
  await new Promise((r) => setTimeout(r, 1500)); // a history read and a tick of the timer
  const back = await page.eval<Lines>(LINES);
  await shot(page, "2-live-2-back-in-the-chat");
  assert.equal(back.all.length, 1, `one working line, not two: ${JSON.stringify(back)}`);
  const head2 = await page.eval<string>(HEAD);
  const after = seconds(head2);
  assert.ok(after !== null && after >= before, `the timer carries on, it doesn't restart: ${head1} → ${head2}`);
  const kept = await page.eval<{ text: string; queued: boolean; running: number }>(`({
    text: document.querySelector(".crew-thread").innerText,
    queued: [...document.querySelectorAll(".crew-turn-head")].some((h) => /queued/.test(h.textContent) && h.querySelector("button")),
    running: document.querySelectorAll(".chat-steps .cs-step.going").length,
  })`);
  assert.ok(kept.text.includes("Checking the disks now. While you were away: Backup share is at 34%."), "her words, including those written while away");
  assert.ok(kept.queued, "the queued message is still there with its Cancel");
  assert.equal(kept.running, 0, "the tool that finished while away shows finished");

  // the live reply is the one on screen again: her next words land at once, and Stop is there for it
  assert.equal(back.following.length, 0, `the reply's own line, not "following along": ${JSON.stringify(back)}`);
  assert.ok(await page.eval(`[...document.querySelectorAll(".composer-actions .btn")].some((b) => b.textContent.trim() === "Stop")`), "Stop is offered");
  for (const s of streams) sse(s, "assistant.delta", { delta: " Media share is at 61%." });
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Media share is at 61%.")`, "her next words, live", 3000);
  assert.equal((await page.eval<Lines>(LINES)).all.length, 1, "still one line");
  await shot(page, "2-live-3-next-words");

  // Stop reaches the run, and the line goes
  await page.click(`[...document.querySelectorAll(".composer-actions .btn")].find((b) => b.textContent.trim() === "Stop")`, "Stop");
  await page.waitFor(`${LINES}.all.length === 0`, "no working line once stopped");
  assert.equal(await page.eval(`document.querySelectorAll(".crew-turn-assistant").length`), 2, "one reply for the turn, not two");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("2c. leaving Crew for another view mid-reply and coming back: one line, following along", { skip: SKIP, timeout: 120_000 }, async () => {
  // the chat view is drawn afresh, so the reply can't be painted back: it's followed from what Hermes saved, on one line
  const page = await openChat("other-chat", { width: 1440, height: 900 });
  await page.fill(`document.querySelector(".composer textarea")`, "Anything else today?");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await page.click(`document.querySelector('.activity .act-btn[aria-label="Command"]')`, "Command");
  await page.waitFor(`!document.querySelector(".composer-bar")`, "away from Crew");
  await page.click(`document.querySelector('.activity .act-btn[aria-label="Crew"]')`, "Crew");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Anything else today?")`, "the chat again");
  await new Promise((r) => setTimeout(r, 1500));
  const l = await page.eval<Lines>(LINES);
  await shot(page, "2-live-4-back-from-another-view");
  assert.equal(l.all.length, 1, `one line, not two: ${JSON.stringify(l)}`);
  assert.equal(l.following.length, 1, "it's the following-along line");
  for (const s of streams) { sse(s, "run.completed", {}); s.end(); }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("2b. a turn started somewhere else still shows one working line by itself", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("elsewhere-chat", { width: 1440, height: 900 });
  // nothing written yet and its steps open: the step under way is the working line (no second line repeating it)
  const SAYS = `(() => { const l = ${LINES}; return { ...l, going: document.querySelectorAll(".chat-steps .cs-step.going").length }; })()`;
  await page.waitFor(`(() => { const l = ${SAYS}; return l.all.length + l.going >= 1; })()`, "the working line");
  await new Promise((r) => setTimeout(r, 1200));
  const l = await page.eval<Lines & { going: number }>(SAYS);
  assert.equal(l.all.length + l.going, 1, `one line: ${JSON.stringify(l)}`);
  assert.match(await page.eval<string>(HEAD), /^Working for \d+ (h|min|s)\b.* · 1 step$/, "its time (since the message it answers) on the steps' head line");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 3. code blocks ───────────────────────────────────────
const CODE = `(() => [...document.querySelectorAll(".crew-thread .md pre")].map((pre) => ({
  lang: pre.querySelector(":scope > .md-lang")?.textContent ?? "",
  text: pre.querySelector("code")?.textContent ?? "",
  spans: pre.querySelectorAll("code span").length,
  keyword: (() => { const k = pre.querySelector("code .hljs-keyword"); return k ? getComputedStyle(k).color : null; })(),
  plain: getComputedStyle(pre.querySelector("code") ?? pre).color,
})))()`;

test("3. code blocks: the language in the strip, the code coloured, a hostile fence inert", { skip: SKIP, timeout: 300_000 }, async () => {
  for (const [name, size, look] of [["desktop-1440", { width: 1440, height: 900 }, {}], ["desktop-3440", { width: 3440, height: 1440 }, {}], ["phone-390", { width: 390, height: 844 }, { mobile: true, touch: true }]] as const) {
    const page = await openChat("code-chat", size, look);
    await page.waitFor(`document.querySelectorAll(".crew-thread .md pre").length === 9`, "nine code blocks");
    await page.waitFor(`document.querySelectorAll(".crew-thread .md pre code span").length > 5`, "the colours", 10_000);
    const blocks = await page.eval<{ lang: string; text: string; spans: number; keyword: string | null; plain: string }[]>(CODE);
    assert.deepEqual(blocks.map((b) => b.lang), ["bash", "json", "python", "typescript", "", "", "", "", "javascript"],
      "named in plain words; nothing for no language or an odd one");
    assert.ok(blocks[0].spans > 0 && blocks[2].spans > 0 && blocks[3].spans > 0, "bash, python and ts are coloured");
    assert.equal(blocks[4].spans, 0, "a block with no language stays plain");
    assert.equal(blocks[0].text, "# disk use on the NAS\ndf -h /mnt/nas | tail -n 1\necho \"done\" && exit 0\n", "colouring never changes the text");
    assert.equal(blocks[8].text.replace(/\n$/, ""), HOSTILE_TEXT, "the hostile block's text is exactly what was written");
    const k = blocks.find((b) => b.keyword)!;
    assert.notEqual(k.keyword, k.plain, "keywords stand out from plain code");
    // nothing in it ran or became markup
    const inert = await page.eval<{ pwned: unknown; scripts: number; imgs: number; on: string[]; classes: string[] }>(`({
      pwned: window.__pwned ?? null,
      scripts: document.querySelectorAll(".crew-thread script").length,
      imgs: document.querySelectorAll(".crew-thread pre img").length,
      on: [...document.querySelectorAll(".crew-thread *")].flatMap((el) => [...el.attributes].map((a) => a.name)).filter((n) => /^on/i.test(n)),
      classes: [...document.querySelectorAll(".crew-thread pre code[class]")].map((c) => c.className).filter((c) => !/^language-[a-z]+( hljs)?$/.test(c)),
    })`);
    assert.deepEqual(inert, { pwned: null, scripts: 0, imgs: 0, on: [], classes: [] });
    // Copy still copies the code as written, under the label
    const strip = await page.eval<{ copyTop: number; codeTop: number; langRight: number; copyLeft: number }>(`(() => {
      const pre = document.querySelectorAll(".crew-thread .md pre")[0];
      return { copyTop: pre.querySelector(".md-copy").getBoundingClientRect().bottom, codeTop: pre.querySelector("code").getBoundingClientRect().top,
        langRight: pre.querySelector(".md-lang").getBoundingClientRect().right, copyLeft: pre.querySelector(".md-copy").getBoundingClientRect().left };
    })()`);
    assert.ok(strip.copyTop <= strip.codeTop, "Copy stays above the code");
    assert.ok(strip.langRight < strip.copyLeft, "the language name doesn't run under Copy");
    await page.eval(`document.querySelectorAll(".crew-thread .md pre")[0].scrollIntoView({ block: "start" })`);
    await shot(page, `3-code-${name}-1`);
    await page.eval(`document.querySelectorAll(".crew-thread .md pre")[5].scrollIntoView({ block: "start" })`);
    await shot(page, `3-code-${name}-2-odd-fences`);
    if (name === "desktop-1440") { // the light look too
      await page.eval(`document.documentElement.dataset.theme = "light"`);
      await page.eval(`document.querySelectorAll(".crew-thread .md pre")[0].scrollIntoView({ block: "start" })`);
      await shot(page, `3-code-${name}-3-light`);
    }
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

// ── 4. a streaming chat keeps its own transcript ─────────
const desk = { width: 1440, height: 900 };
// a chat in the side list, its Show More pressed first when it's further down
const inList = async (page: Page, title: string) => {
  const more = `document.querySelector(".crew-list .crew-more")`;
  await page.waitFor(`${row(title)} || ${more}`, "the chats");
  if (!(await page.eval(`!!${row(title)}`))) await page.click(more, "Show More");
  await page.waitFor(row(title), `${title} in the list`);
};
const goTo = async (page: Page, title: string) => {
  await inList(page, title);
  await page.click(row(title), title);
};
const say = async (page: Page, text: string) => { await page.fill(`document.querySelector(".composer textarea")`, text); await page.press("Enter"); };
const threadText = (page: Page) => page.eval<string>(`document.querySelector(".crew-thread").innerText`);
const times = (hay: string, needle: string) => hay.split(needle).length - 1;
const STOP = `[...document.querySelectorAll(".composer-actions .btn")].find((b) => b.textContent.trim() === "Stop")`;
const QUEUED = `[...document.querySelectorAll(".crew-turn-head")].filter((h) => /queued/.test(h.textContent) && h.querySelector("button")).length`;
const OK_ASKED = `[...document.querySelectorAll(".crew-thread .crew-ap")].filter((b) => /needs your OK/.test(b.textContent) && b.querySelector("button")).length`;
// the reply's run ends: its final words, and Hermes' saved copy of it says the same
const finish = (sid: string, content: string) => {
  const res = bySid.get(sid)!;
  events.push(`end ${sid}`);
  sse(res, "assistant.completed", { content });
  sse(res, "run.completed", {});
  res.end();
  const a = history[sid].findLast((m) => m.role === "assistant");
  a.content = content;
  delete a.tool_calls;
  saveForwardChat(sid);
};
const until = async (ok: () => boolean, what: string, ms = 10_000) => {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
};
// In the page, around its own requests: a gate holds the answer to the next request whose address matches until the test
// opens it (the chat's code hears nothing before then; the server has long since answered), `__log` keeps the order
// requests were made in, and `__done` notes each held answer once the chat's own code has had it.
const HEAR = `(() => { if (window.__done) return; window.__done = []; window.__log = []; window.__gates = {}; const f = window.fetch;
  window.__gate = (k, re) => { let open; const p = new Promise((r) => (open = r)); window.__gates[k] = { re: new RegExp(re), p, open, arrived: false }; };
  window.fetch = async (...a) => { const u = String(a[0]?.url ?? a[0]); window.__log.push(u.replace(/^https?:\\/\\/[^/]+/, ""));
    const r = await f(...a);
    for (const [k, g] of Object.entries(window.__gates)) if (!g.arrived && g.re.test(u)) { g.arrived = true; await g.p;
      r.clone().text().finally(() => setTimeout(() => window.__done.push(k), 0)); break; }
    return r; }; })()`;
const stopRun = async (page: Page) => {
  await page.click(STOP, "Stop");
  await page.waitFor(`${LINES}.all.length === 0`, "no working line once stopped");
};

test("4a. /new mid-reply and back: the reply, its tool steps, the approval and the queued message are all there", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("new-a", desk);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  const res = bySid.get("new-a")!;
  sse(res, "approval.request", { run_id: "run-new-a", request_id: "req-1", command: "rm -rf /tmp/scratch", description: "Clear the scratch folder" });
  await page.waitFor(`${OK_ASKED} === 1`, "the approval");
  await say(page, "/queue Then check the backups");
  await page.waitFor(`${QUEUED} === 1`, "the queued message");

  await say(page, "/new");
  await page.waitFor(`document.querySelector(".crew-need") && !document.querySelector(".crew-thread").textContent.includes("Check the disks please")`, "a new conversation");
  sse(res, "assistant.delta", { delta: " While you were away: Backup share is at 34%." });
  sse(res, "tool.completed", { tool_name: "terminal", preview: "Filesystem Size Used" });
  await goTo(page, "Morning check");
  await page.waitFor(`${row("Morning check")}?.classList.contains("selected") && ${STOP}`, "the chat again, Stop with it");
  await page.settle();
  const t = await threadText(page);
  await shot(page, "4a-new-then-back");
  assert.ok(t.includes("All quiet overnight."), "the chat's history");
  assert.ok(t.includes("Checking the disks now. While you were away: Backup share is at 34%."), "her words, those written while away too");
  assert.equal(await page.eval(OK_ASKED), 1, "the approval, still asking");
  assert.equal(await page.eval(QUEUED), 1, "the queued message with its Cancel");
  assert.equal(await page.eval(`document.querySelectorAll(".chat-steps .cs-step").length`), 1, "the tool step");
  assert.ok(await page.eval(`!!${STOP}`), "Stop, for the reply that's on screen");
  assert.equal((await page.eval<Lines>(LINES)).all.length, 1, "one working line");
  for (const s of streams) sse(s, "assistant.delta", { delta: " Media share is at 61%." });
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Media share is at 61%.")`, "her next words, live", 3000);
  // the reply's own working line reads as clearly as the following-along one
  const working = await page.eval<string>(`getComputedStyle([...document.querySelectorAll(".crew-reply > .crew-working")].find((el) => el.querySelector(".dot.working"))).color`);
  assert.equal(working, "rgb(138, 143, 148)", "the working line in the steel grey, not the dim one");
  await stopRun(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("4b. a queued message that goes while its chat is loading again: the chat's history stays, the saved copy doubles nothing", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("queue-a", desk);
  await page.eval(HEAR);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/queue Then check the backups");
  await page.waitFor(`${QUEUED} === 1`, "the queued message");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");

  // her run ends while Calendar is showing. The moment the page hears it end (before its queued message goes, 300 ms
  // later) the chat is opened again, and the history read that opening makes is held until the test lets it land
  await inList(page, "Night shift");
  await page.eval(`(() => { window.__gate("history", "/sessions/queue-a/messages$"); window.__log.length = 0;
    const back = () => { removeEventListener("crew-inflight", back); ${row("Night shift")}.click(); };
    if (${row("Night shift")}) addEventListener("crew-inflight", back); })()`);
  assert.ok(await page.eval(`!!${row("Night shift")}`), "the chat is in the side list");
  finish("queue-a", "Checking the disks now. Disks are fine.");
  await page.waitFor(`window.__gates.history.arrived`, "the chat's history read, held");
  await page.waitFor(`window.__log.some((u) => u.endsWith("/sessions/queue-a/stream"))`, "the queued message going out");
  const order = await page.eval<string[]>(`window.__log.filter((u) => /sessions\\/queue-a\\/(messages|stream)$/.test(u))`);
  assert.ok(order[0]?.endsWith("/messages"), `the chat was opened before its queued message went: ${order.join(", ")}`);
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Then check the backups") && ${QUEUED} === 0`, "the queued message sent as a turn of its own");
  await page.settle();
  let t = await threadText(page);
  await shot(page, "4b-queued-while-loading-1-held");
  for (const said of ["How did the night go?", "The night shift finished clean.", "Check the disks please", "Disks are fine.", "Then check the backups"])
    assert.ok(t.includes(said), `with the history still on its way: "${said}" is there`);

  // the history lands: nothing lost, nothing doubled
  await page.eval(`window.__gates.history.open()`);
  await page.waitFor(`window.__done.includes("history") && !document.querySelector(".crew-pane").innerText.includes("Reconnecting to this chat")`, "the history read landing");
  await page.settle();
  t = await threadText(page);
  await shot(page, "4b-queued-while-loading-2-landed");
  for (const said of ["How did the night go?", "The night shift finished clean.", "Check the disks please", "Disks are fine.", "Then check the backups"])
    assert.equal(times(t, said), 1, `"${said}" once: ${JSON.stringify(t)}`);
  assert.equal(await page.eval(`document.querySelectorAll(".crew-turn-assistant").length`), 3, "three replies: the saved one, the finished one, the live one");
  await stopRun(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("4c. a Steer or an approval confirmed after another chat was opened lands in the chat it came from", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("steer-a", desk);
  await page.eval(HEAR);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");

  await page.eval(`window.__gate("steer", "/steer$")`);
  await say(page, "/steer also check the NAS copy");
  await page.waitFor(`window.__gates.steer?.arrived`, "the Steer answered, held before the chat hears it");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  await page.eval(`window.__gates.steer.open()`);
  await page.waitFor(`window.__done.includes("steer")`, "the Steer confirmed");
  await page.settle();
  assert.ok(!(await threadText(page)).includes("also check the NAS copy"), "nothing of that chat's in Calendar");
  await goTo(page, "NAS health");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Check the disks please")`, "the chat again");
  await page.settle();
  assert.ok(await page.eval(`[...document.querySelectorAll(".crew-turn-user")].some((u) => u.textContent.includes("also check the NAS copy") && /steered into/.test(u.textContent))`), "the steer, in its own chat");

  sse(bySid.get("steer-a")!, "approval.request", { run_id: "run-steer-a", request_id: "req-2", command: "rm -rf /tmp/scratch", description: "Clear the scratch folder" });
  await page.waitFor(`${OK_ASKED} === 1`, "the approval");
  await page.eval(`window.__gate("approval", "/approval$")`);
  await page.click(`[...document.querySelectorAll(".crew-thread .crew-ap button")].find((b) => b.textContent.trim() === "Allow once")`, "Allow once");
  await page.waitFor(`window.__gates.approval?.arrived`, "the answer taken, held before the chat hears it");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  await page.eval(`window.__gates.approval.open()`);
  await page.waitFor(`window.__done.includes("approval")`, "the answer confirmed");
  await page.settle();
  assert.ok(!(await threadText(page)).toLowerCase().includes("answered"), "nothing of that chat's in Calendar");
  await goTo(page, "NAS health");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Check the disks please")`, "the chat again");
  await page.settle();
  await shot(page, "4c-steer-and-approval-back-home");
  assert.ok(await page.eval(`[...document.querySelectorAll(".crew-thread .crew-ap.done .ap-who")].some((label) => label.checkVisibility() && label.textContent === "Answered: Allow once")`), "the approval shows answered");
  assert.equal(await page.eval(OK_ASKED), 0, "and asks no more");
  await stopRun(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 5. colouring ─────────────────────────────────────────
const BLOCKS = `[...document.querySelectorAll(".crew-thread .md pre")].map((pre) => ({ lang: pre.querySelector(":scope > .md-lang")?.textContent ?? "", spans: pre.querySelectorAll("code span").length }))`;

test("5a. fences named constructor, toString or hasOwnProperty spoil nothing after them", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("odd-fences", desk);
  await page.waitFor(`document.querySelectorAll(".crew-thread .md pre").length === 6`, "six code blocks");
  await page.waitFor(`[...document.querySelectorAll(".crew-thread .md pre")].at(-1).querySelectorAll("code span").length > 0`, "the last block coloured", 10_000);
  const b = await page.eval<{ lang: string; spans: number }[]>(BLOCKS);
  assert.deepEqual(b.map((x) => x.lang), ["constructor", "bash", "tostring", "python", "hasownproperty", "json"], "each named by its own word");
  assert.deepEqual(b.map((x) => x.spans > 0), [false, true, false, true, false, true], "the odd ones plain, every block after them coloured");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("5b. blocks too big to colour stay plain; an ordinary one after them still colours", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("big-fences", desk);
  await page.waitFor(`document.querySelectorAll(".crew-thread .md pre").length === 3`, "three code blocks");
  await page.waitFor(`[...document.querySelectorAll(".crew-thread .md pre")].at(-1).querySelectorAll("code span").length > 0`, "the small block coloured", 10_000);
  const b = await page.eval<{ lang: string; spans: number }[]>(BLOCKS);
  assert.deepEqual(b.map((x) => x.lang), ["python", "bash", "bash"]);
  assert.deepEqual(b.map((x) => x.spans > 0), [false, false, true], "2,100 lines and 60,000 characters stay plain");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("5c. while a reply streams: a finished block is coloured and stays coloured; the one still being written waits", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("stream-code", desk);
  await say(page, "Show me");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  const res = bySid.get("stream-code")!;
  sse(res, "assistant.delta", { delta: "\n\n```bash\necho one && exit 0\n```\n\nThen" });
  const FIRST = `[...document.querySelectorAll(".crew-turn-assistant")].at(-1).querySelector(".md pre code")`;
  await page.waitFor(`${FIRST}?.querySelector("span")`, "the finished block coloured mid-reply", 10_000);
  // every change to the thread from here on: the finished block is never seen plain again
  await page.eval(`(() => { window.__plain = 0; window.__seen = 0; window.__mo = new MutationObserver(() => { window.__seen++; const c = ${FIRST}; if (c && !c.querySelector("span")) window.__plain++; });
    window.__mo.observe(document.querySelector(".crew-thread"), { childList: true, subtree: true, characterData: true }); })()`);
  for (const w of ["one", "two", "three", "four", "five"]) {
    sse(res, "assistant.delta", { delta: ` ${w}` });
    await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Then one${["", " two", " two three", " two three four", " two three four five"][["one", "two", "three", "four", "five"].indexOf(w)]}")`, `the word ${w}`);
  }
  sse(res, "assistant.delta", { delta: ":\n\n```python\nx = 1\n" });
  await page.waitFor(`[...document.querySelectorAll(".crew-turn-assistant")].at(-1).querySelectorAll(".md pre").length === 2`, "a block still being written");
  sse(res, "assistant.delta", { delta: "y = 2\n" });
  await page.waitFor(`[...document.querySelectorAll(".crew-turn-assistant")].at(-1).querySelector(".md pre:last-of-type code")?.textContent.includes("y = 2")`, "its next line");
  await page.settle();
  await page.settle();
  const open = await page.eval<number>(`[...document.querySelectorAll(".crew-turn-assistant")].at(-1).querySelectorAll(".md pre")[1].querySelectorAll("code span").length`);
  const seen = await page.eval<{ plain: number; seen: number }>(`({ plain: window.__plain, seen: window.__seen })`);
  assert.ok(seen.seen >= 6, `the thread changed with every word (${seen.seen})`);
  assert.equal(seen.plain, 0, `the finished block never went plain while she wrote (${seen.plain} of ${seen.seen})`);
  assert.equal(open, 0, "the block still being written isn't coloured yet");
  const full = "Checking the disks now.\n\n```bash\necho one && exit 0\n```\n\nThen one two three four five:\n\n```python\nx = 1\ny = 2\n```";
  finish("stream-code", full);
  await page.waitFor(`[...document.querySelectorAll(".crew-turn-assistant")].at(-1).querySelectorAll(".md pre")[1]?.querySelector("code span")`, "coloured once the reply is done", 10_000);
  await page.eval(`window.__mo.disconnect()`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 6. the look ──────────────────────────────────────────
const lum = (rgb: string) => {
  const [r, g, b] = rgb.match(/\d+(\.\d+)?/g)!.slice(0, 3).map((x) => Number(x) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
const LOOK = `(() => {
  const pres = [...document.querySelectorAll(".crew-thread .md pre")];
  const json = pres.find((p) => p.querySelector(".md-lang")?.textContent === "json"), py = pres.find((p) => p.querySelector(".md-lang")?.textContent === "python");
  const bash = pres.find((p) => p.querySelector(".md-lang")?.textContent === "bash");
  const c = (el) => el ? getComputedStyle(el).color : null;
  return {
    pre: getComputedStyle(bash).backgroundColor, strip: getComputedStyle(bash, "::before").backgroundColor, copy: getComputedStyle(bash.querySelector(".md-copy")).backgroundColor,
    keyword: c(py.querySelector(".hljs-keyword")), comment: c(bash.querySelector(".hljs-comment")),
    attr: c(json.querySelector(".hljs-attr")), string: c(json.querySelector(".hljs-string")), text: getComputedStyle(json.querySelector("code")).color,
    send: getComputedStyle([...document.querySelectorAll(".composer .btn.primary")][0]).backgroundColor,
  };
})()`;
type Look = { pre: string; strip: string; copy: string; keyword: string; comment: string; attr: string; string: string; text: string; send: string };

test("6. the look: a calmer accent for code on dark, light code surfaces in order, keys apart from strings, the following line readable", { skip: SKIP, timeout: 300_000 }, async () => {
  const numbers: Record<string, unknown> = {};
  for (const [name, size, look] of [["desktop-1440", desk, {}], ["phone-390", { width: 390, height: 844 }, { mobile: true, touch: true }]] as const) {
    const page = await openChat("code-chat", size, look);
    await page.waitFor(`document.querySelectorAll(".crew-thread .md pre code span").length > 5`, "the colours", 10_000);
    await page.eval(`document.querySelectorAll(".crew-thread .md pre")[0].scrollIntoView({ block: "start" })`);
    const dark = await page.eval<Look>(LOOK);
    await shot(page, `6-code-${name}-dark`);
    await page.eval(`document.documentElement.dataset.theme = "light"`);
    await page.settle();
    const light = await page.eval<Look>(LOOK);
    await shot(page, `6-code-${name}-light`);
    await page.eval(`delete document.documentElement.dataset.theme`);
    numbers[name] = { dark, light };
    // dark: keywords in the calmer amber, not the Send button's Signal Yellow
    assert.equal(dark.keyword, "rgb(212, 166, 74)", "dark keywords: the code accent");
    assert.notEqual(dark.keyword, dark.send, "not the Send button's colour");
    // light: the code body lighter than its strip, Copy on the body's colour, keywords and comments at 4.5:1 or better
    assert.equal(light.pre, "rgb(239, 235, 226)", "light code body: --bg-2");
    assert.equal(light.strip, "rgb(230, 225, 213)", "light strip: --bg-3");
    assert.equal(light.copy, "rgb(239, 235, 226)", "light Copy: --bg-2");
    for (const [k, v] of [["keyword", light.keyword], ["comment", light.comment]] as const) assert.ok(contrast(v, light.pre) >= 4.5, `light ${k} ${v} on ${light.pre}: ${contrast(v, light.pre)}:1`);
    for (const [k, v] of [["keyword", dark.keyword], ["comment", dark.comment]] as const) assert.ok(contrast(v, dark.pre) >= 4.5, `dark ${k} ${v} on ${dark.pre}: ${contrast(v, dark.pre)}:1`);
    // keys in the text colour, string values in the softer grey
    for (const l of [dark, light]) { assert.equal(l.attr, l.text, "a key reads as text"); assert.notEqual(l.string, l.attr, "a string value doesn't look like a key"); }
    numbers[`${name}-contrast`] = { darkKeyword: contrast(dark.keyword, dark.pre), darkComment: contrast(dark.comment, dark.pre), lightKeyword: contrast(light.keyword, light.pre), lightComment: contrast(light.comment, light.pre) };
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  // the following-along line (a reply sent, Crew left and come back to): steel grey, readable, close under the turn it follows
  const page = await openChat("follow-a", desk);
  await say(page, "Anything new on the shares?");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await page.click(`document.querySelector('.activity .act-btn[aria-label="Command"]')`, "Command");
  await page.waitFor(`!document.querySelector(".composer-bar")`, "away from Crew");
  await page.click(`document.querySelector('.activity .act-btn[aria-label="Crew"]')`, "Crew");
  // the turn above it too: the line shows as soon as the chat is open, a moment before its messages have loaded
  await page.waitFor(`document.querySelector(".crew-turn + .crew-following .dot.working")`, "the following line under its turn");
  for (const theme of ["dark", "light"]) {
    if (theme === "light") await page.eval(`document.documentElement.dataset.theme = "light"`);
    await page.eval(`document.querySelector(".crew-following").scrollIntoView({ block: "center" })`);
    await page.settle();
    const f = await page.eval<{ color: string; bg: string; gap: number }>(`(() => {
      const line = document.querySelector(".crew-following"), turn = line.previousElementSibling;
      let el = line, bg = "rgba(0, 0, 0, 0)";
      while (el && (bg === "rgba(0, 0, 0, 0)" || bg === "transparent")) { bg = getComputedStyle(el).backgroundColor; el = el.parentElement; }
      return { color: getComputedStyle(line).color, bg, gap: Math.round(line.getBoundingClientRect().top - turn.getBoundingClientRect().bottom) };
    })()`);
    await shot(page, `6-following-${theme}`);
    numbers[`following-${theme}`] = { ...f, contrast: contrast(f.color, f.bg) };
    assert.equal(f.color, theme === "dark" ? "rgb(138, 143, 148)" : "rgb(91, 97, 103)", "--text-3");
    assert.ok(contrast(f.color, f.bg) >= 4.5, `following line ${contrast(f.color, f.bg)}:1`);
    assert.ok(f.gap >= 8 && f.gap <= 12, `about 10px under the turn (${f.gap})`);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
  if (SHOTS) writeFileSync(join(SHOTS, "6-look.json"), JSON.stringify(numbers, null, 2));
});

// ── 7. read aloud ────────────────────────────────────────
const AUTO = (mode: string) => `try { localStorage.setItem("bwos.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("bwos.prefs.v1") || "{}"), voiceMode: ${JSON.stringify(mode)} })); } catch {}`;

test("7. voice mode \"read replies aloud\": a reply that ends on screen is read once; one that ends after Crew was left is never read", { skip: SKIP, timeout: 120_000 }, async () => {
  let page = await openChat("voice-a", desk, { init: AUTO("auto") });
  await say(page, "Read me the news");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  const before = spoken.length, t1 = Date.now();
  finish("voice-a", "The news is quiet today.");
  await until(() => spoken.length > before, "the reply read aloud");
  const took = Date.now() - t1;
  assert.deepEqual(spoken.slice(before), ["The news is quiet today."], "read, once");
  await page.close();

  page = await openChat("voice-b", desk, { init: AUTO("auto") });
  await say(page, "And the weather?");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await page.click(`document.querySelector('.activity .act-btn[aria-label="Command"]')`, "Command");
  await page.waitFor(`!document.querySelector(".composer-bar")`, "away from Crew");
  const n = spoken.length;
  // every request the page makes is logged as it's made (HEAR). The page decides whether to read the reply in the same
  // stretch of code that hears the run end (it tells "crew-inflight" first); once that and everything it set going has
  // run (two turns of the event loop after it), a reading would have asked for its voice already
  await page.eval(HEAR);
  await page.eval(`(() => { window.__heard = false; window.__mark = window.__log.length;
    const go = () => { removeEventListener("crew-inflight", go); setTimeout(() => setTimeout(() => { window.__heard = true; }, 0), 0); };
    addEventListener("crew-inflight", go); })()`);
  finish("voice-b", "Sunny all afternoon.");
  await page.waitFor(`window.__heard`, "the page hearing the reply end");
  const asks = await page.eval<string[]>(`window.__log.slice(window.__mark).filter((u) => u.startsWith("/os/api/speech"))`);
  assert.deepEqual(asks, [], "the page never asked for the reply to be spoken");
  assert.equal(spoken.length, n, `nothing read after Crew was left: ${JSON.stringify(spoken.slice(n))}`);
  assert.ok(took >= 0);
  await page.eval(AUTO("off"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 8. one queue per chat, through the handoff ───────────
const QUEUED_ROW = (words: string) => `[...document.querySelectorAll(".crew-turn")].find((t) => t.textContent.includes(${JSON.stringify(words)}) && /queued/.test(t.querySelector(".crew-turn-head")?.textContent ?? ""))`;

test("8a. Cancel pressed on a queued message just after the reply ends, before it goes: it never goes; the next one does", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("cancel-a", desk);
  await page.eval(HEAR);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/queue First queued");
  await say(page, "/queue Second queued");
  await page.waitFor(`${QUEUED} === 2`, "two queued messages");
  // the reply ends; a tenth of a second after the page hears it (the queued message goes 300 ms after), Cancel
  await page.eval(`(() => { const go = () => { removeEventListener("crew-inflight", go);
    setTimeout(() => { const row = ${QUEUED_ROW("First queued")}; window.__pressed = !!row; row?.querySelector(".crew-turn-head button")?.click(); }, 100); };
    addEventListener("crew-inflight", go); })()`);
  finish("cancel-a", "Disks are fine.");
  await page.waitFor(`window.__pressed !== undefined`, "Cancel pressed");
  assert.equal(await page.eval(`window.__pressed`), true, "the queued row was there to cancel");
  await until(() => asked("cancel-a").length > 1, "a queued message going out");
  assert.deepEqual(asked("cancel-a"), ["Check the disks please", "Second queued"], "the cancelled one never went; the next one did");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Second queued") && ${QUEUED} === 0`, "the second one sent as its own turn");
  await page.settle();
  await shot(page, "8a-cancel-in-the-handoff");
  assert.ok(!(await threadText(page)).includes("First queued"), "and isn't on screen");
  await stopRun(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("8b. the chat opened again just as its reply ends: the rest of its queue stays on screen with Cancel", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("back-a", desk);
  await page.eval(HEAR);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/queue First queued");
  await say(page, "/queue Second queued");
  await page.waitFor(`${QUEUED} === 2`, "two queued messages");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  await inList(page, "Back check");
  // the moment the page hears the reply end, the chat is opened again; its history read lands before the queued one goes
  await page.eval(`(() => { const back = () => { removeEventListener("crew-inflight", back); ${row("Back check")}.click(); }; addEventListener("crew-inflight", back); })()`);
  finish("back-a", "Disks are fine.");
  await until(() => asked("back-a").includes("First queued"), "the first queued message going out");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("First queued") && ${QUEUED} === 1`, "the first one sent, the second still queued", 5000);
  await page.settle();
  await shot(page, "8b-back-in-the-handoff");
  const t = await threadText(page);
  for (const said of ["All quiet overnight.", "Check the disks please", "Disks are fine.", "First queued", "Second queued"]) assert.equal(times(t, said), 1, `"${said}" once`);
  assert.ok(await page.eval(`!!${QUEUED_ROW("Second queued")}?.querySelector(".crew-turn-head button")`), "the second one keeps its Cancel");
  // Cancel by its own id, now that the queue went through the handoff: the second one never goes
  await page.click(`${QUEUED_ROW("Second queued")}.querySelector(".crew-turn-head button")`, "Cancel on the second");
  await page.waitFor(`${QUEUED} === 0`, "no queued messages");
  // one more behind it: once the run ends that one goes, and the cancelled one would have gone before it
  await say(page, "/queue Third queued");
  await page.waitFor(`${QUEUED} === 1`, "the third queued");
  finish("back-a", "First one done.");
  await until(() => asked("back-a").includes("Third queued"), "the third going out");
  assert.deepEqual(asked("back-a"), ["Check the disks please", "First queued", "Third queued"], "the cancelled one never went");
  await stopRun(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("8c. a reply whose live view dropped: the queued message waits until that run has really ended", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("drop-a", desk);
  await page.eval(HEAR);
  // the next stream this page reads can be cut on its side (a phone that slept), while the OS reads Hermes on to the end
  await page.eval(`(() => { const f = window.fetch; window.fetch = async (...a) => {
    const u = String(a[0]?.url ?? a[0]); const r = await f(...a);
    if (!u.endsWith("/sessions/drop-a/stream") || window.__dropSet) return r;
    window.__dropSet = true; const reader = r.body.getReader(); let ctl;
    const body = new ReadableStream({ start(c) { ctl = c; (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) return c.close(); c.enqueue(value); } } catch {} })(); } });
    window.__drop = () => { ctl.error(new TypeError("network error")); reader.cancel().catch(() => {}); };
    return new Response(body, { status: r.status, headers: r.headers }); }; })()`);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/queue Then the backups");
  await page.waitFor(`${QUEUED} === 1`, "the queued message");
  const mark = await page.eval<number>(`window.__log.length`);
  await page.eval(`window.__drop()`);
  await page.waitFor(`${LINES}.following.length === 1`, "the page following along instead");
  // either the page asks whether the run is still going, or (the fault) sends the queued message straight away
  await page.waitFor(`window.__log.slice(${mark}).some((u) => u.endsWith("/sessions/drop-a/running") || u.endsWith("/sessions/drop-a/stream"))`, "the page's next move", 5000);
  assert.deepEqual(await page.eval(`window.__log.slice(${mark}).filter((u) => u.endsWith("/sessions/drop-a/stream"))`), [], "nothing sent while the run goes on");
  assert.equal(await page.eval(QUEUED), 1, "still queued, with its Cancel");
  await shot(page, "8c-dropped-waiting");
  finish("drop-a", "Checking the disks now. Disks are fine.");
  await until(() => asked("drop-a").includes("Then the backups"), "the queued message going once the run ended");
  const order = events.filter((e) => e.endsWith(" drop-a"));
  assert.deepEqual(order, ["stream drop-a", "end drop-a", "stream drop-a"], "the next message went only after the run ended");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Then the backups") && ${QUEUED} === 0`, "sent as its own turn");
  await until(() => bySid.has("drop-a"), "its run");
  finish("drop-a", "Backups ran clean.");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Backups ran clean.") && ${LINES}.all.length === 0`, "its reply, and no working line left over");
  await page.settle();
  const t = await threadText(page);
  await shot(page, "8c-dropped-then-sent");
  for (const said of ["Check the disks please", "Disks are fine.", "Then the backups", "Backups ran clean."]) assert.equal(times(t, said), 1, `"${said}" once: ${JSON.stringify(t)}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 9. a late history answer ─────────────────────────────
test("9. a history read overtaken by the queued turn's whole run is merged when it lands, never laid over it", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("late-a", desk);
  await page.eval(HEAR);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/queue Then the backups");
  await page.waitFor(`${QUEUED} === 1`, "the queued message");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  await inList(page, "Late history");
  await page.eval(`(() => { window.__gate("history", "/sessions/late-a/messages$");
    const back = () => { removeEventListener("crew-inflight", back); ${row("Late history")}.click(); }; addEventListener("crew-inflight", back); })()`);
  finish("late-a", "Checking the disks now. Disks are fine.");
  await page.waitFor(`window.__gates.history.arrived`, "the chat's history read, held");
  await until(() => asked("late-a").includes("Then the backups"), "the queued message going out");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Then the backups") && ${QUEUED} === 0`, "sent as its own turn");
  finish("late-a", "Checking the disks now. Backups ran clean.");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Backups ran clean.") && ${LINES}.all.length === 0`, "its whole run, finished");
  await page.settle();
  // now the old answer lands
  await page.eval(`window.__gates.history.open()`);
  await page.waitFor(`window.__done.includes("history")`, "the held history landing");
  await page.settle();
  const t = await threadText(page);
  await shot(page, "9-late-history-landed");
  for (const said of ["All quiet overnight.", "Check the disks please", "Disks are fine.", "Then the backups", "Backups ran clean."])
    assert.equal(times(t, said), 1, `"${said}" once: ${JSON.stringify(t)}`);
  assert.equal(await page.eval(`document.querySelectorAll(".crew-turn-assistant").length`), 3, "three replies");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 10. /clear mid-reply ─────────────────────────────────
test("10. /clear while a reply streams: the reply keeps coming and finishes on screen", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("clear-a", desk);
  await say(page, "Check the disks please");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Checking the disks now.")`, "the reply's first words");
  await say(page, "/clear");
  await page.waitFor(`!document.querySelector(".crew-thread").innerText.includes("All quiet overnight.")`, "the screen cleared");
  sse(bySid.get("clear-a")!, "assistant.delta", { delta: " Backup share is at 34%." });
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Backup share is at 34%.")`, "her next words", 5000);
  finish("clear-a", "Checking the disks now. Backup share is at 34%. All done.");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("All done.") && ${LINES}.all.length === 0`, "the finished reply", 5000);
  await shot(page, "10-clear-mid-reply");
  assert.deepEqual(page.errors, []);
  await page.close();
});

// ── 11. answers that come back late ──────────────────────
const lastSystem = (page: Page) => page.eval<string>(`[...document.querySelectorAll(".crew-turn-system")].at(-1)?.innerText ?? ""`);

test("11a. a reasoning pick saved after another chat was opened is that chat's, not the open one's", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("pick-a", desk);
  await page.eval(HEAR);
  await page.eval(`window.__gate("pick", "/sessions/pick-a/runtime$")`);
  await say(page, "/reasoning high");
  await page.waitFor(`window.__gates.pick?.arrived`, "the pick saved, held before the chat hears it");
  await goTo(page, "Calendar");
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Two calls: 10:00")`, "the other chat");
  await page.waitFor(`window.__log.some((u) => u.endsWith("/sessions/other-chat/runtime"))`, "the other chat's own pick read");
  await page.settle();
  await page.eval(`window.__gates.pick.open()`);
  await page.waitFor(`window.__done.includes("pick")`, "the pick confirmed");
  await page.settle();
  await say(page, "/reasoning");
  await page.waitFor(`/Reasoning in this chat/.test(document.querySelector(".crew-thread").innerText)`, "Calendar's reasoning");
  assert.match(await lastSystem(page), /Reasoning in this chat: default/, "the open chat keeps its own");
  await goTo(page, "Reasoning pick");
  await page.waitFor(`${row("Reasoning pick")}?.classList.contains("selected") && document.querySelector(".crew-pane").innerText.includes("All quiet overnight.")`, "the chat it was made in");
  await page.settle();
  await say(page, "/reasoning");
  await page.waitFor(`/Reasoning in this chat/.test(document.querySelector(".crew-thread").innerText)`, "its reasoning");
  assert.match(await lastSystem(page), /Reasoning in this chat: High/, "the pick is that chat's");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("11b. a fork that comes back after another agent was opened opens the copy under the agent it was forked from", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await openChat("fork-a", desk);
  await page.eval(HEAR);
  await page.eval(`window.__gate("fork", "/sessions/fork-a/fork$")`);
  await say(page, "/fork");
  await page.waitFor(`window.__gates.fork?.arrived`, "the copy made, held before the chat hears it");
  await say(page, "/agent otto");
  await page.waitFor(`document.querySelector(".crew-need") && document.querySelector(".crew-to")?.textContent.includes("Otto") && !document.querySelector(".crew-pane").innerText.includes("All quiet overnight.")`, "Otto's new conversation");
  await page.eval(`window.__gates.fork.open()`);
  await page.waitFor(`window.__done.includes("fork")`, "the copy confirmed");
  await page.waitFor(`${row("Fork copy")}?.classList.contains("selected") && document.querySelector(".crew-pane").innerText.includes("All quiet overnight.")`, "the copy opened");
  await page.settle();
  await shot(page, "11b-late-fork");
  const heads = await page.eval<string[]>(`[...document.querySelectorAll(".crew-turn-assistant")].map((t) => t.getAttribute("aria-label") ?? "")`);
  assert.ok(heads.length > 0 && heads.every((h) => h.startsWith("Mira")), `the copy is Mira's: ${JSON.stringify(heads)}`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("reloading a reviewed forward asks for reselection; a failed new chat keeps its original file for retry", { skip: SKIP, timeout: 30_000 }, async () => {
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  opened.add(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const file = { id: "owner-file", name: "proof.txt", abs: join(box.dir, "proof.txt"), type: "file", size: 12, path: "proof.txt" };
  const url = box.base + "/?crew=chat&profile=default";
  await page.goto(url);
  await page.waitFor('!!document.querySelector(".composer textarea")', "a blank chat");
  await page.eval(`(() => {
    const { me } = window.__BWOS_INSTANCE__;
    const key = (...parts) => "bwos.draft.v1:" + JSON.stringify([me?.role ?? "owner", me?.name ?? "owner", false, ...parts]);
    sessionStorage.setItem(key("crew-forward", "default", null), JSON.stringify({ attachment: "messages-old" }));
    const base = key("crew", "default", null, null);
    sessionStorage.setItem(base + ":text", JSON.stringify("My own note."));
    sessionStorage.setItem(base + ":files", JSON.stringify(${JSON.stringify([file, { ...file, id: "messages-old", name: "shared.txt" }])}));
  })()`);
  await page.goto(url + "&reload=1");
  const text = 'document.querySelector(".composer textarea")';
  const send = 'document.querySelector(".send-split .primary")';
  await page.waitFor(`document.querySelector(".crew-pane").innerText.includes("Pick the message again")`, "the incomplete forward notice");
  assert.equal(await page.eval(`${text}.value`), "My own note.");
  assert.equal(await page.eval(`${send}.disabled`), true);
  await page.click(`document.querySelector('[aria-label="Remove forwarded material"]')`, "remove the incomplete forward");
  assert.equal(await page.eval(`${text}.value`), "My own note.");
  assert.equal(await page.eval(`Object.entries(sessionStorage).find(([k]) => k.includes("crew-forward"))[1]`), "null");
  assert.doesNotMatch(await page.eval('document.querySelector(".composer").innerText'), /shared\.txt/);

  await page.eval(`(() => {
    const real = fetch;
    let refused = false;
    window.fetch = (url, opts) => {
      if (!refused && String(url).endsWith("/comms/default/sessions") && opts?.method === "POST") {
        refused = true;
        return Promise.resolve(new Response(JSON.stringify({ error: "Chat start refused for this test." }), { status: 503 }));
      }
      return real(url, opts);
    };
  })()`);
  await page.click(send);
  await page.waitFor(`document.body.innerText.includes("Chat start refused for this test.")`, "the failed start");
  assert.match(await page.eval('document.querySelector(".composer").innerText'), /proof\.txt/);
  assert.equal(await page.eval(`${text}.value`), "My own note.");
  await page.click(send);
  await until(() => asked("draft-retry").length === 1, "the retry to reach the chat");
  assert.equal(times(asked("draft-retry")[0], file.abs), 1);
  assert.match(asked("draft-retry")[0], /^My own note\./);
  finish("draft-retry", "Read it.");
});

test("the Crew history renders a recorded forward literally and a pasted copy in full", { skip: SKIP, timeout: 30_000 }, async () => {
  TITLES["quote-chat"] = "Reading a picture";
  history["quote-chat"] = [
    { id: 1, role: "user", content: "Any news?", timestamp: t0 },
    { id: 2, role: "assistant", content: "No updates.", timestamp: t0 + 5 },
  ];
  saveForwardChat("quote-chat");
  const page = await openChat("quote-chat", { width: 1280, height: 860 });
  const image = box.base + "/outside-picture.png";
  const data = { forwarded: { kind: "messages" as const }, text: '![A picture](' + image + ')\n<img src="' + image + '">', files: [] };
  const input = forwardInput("", data.text, data.forwarded);
  const stream = "/os/api/comms/default/sessions/quote-chat/stream";
  history["quote-chat"].push({ id: 42, role: "user", timestamp: now(), content: input }); // earlier identical paste
  saveForwardChat("quote-chat");
  await page.eval(`void fetch(${JSON.stringify(stream)}, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(${JSON.stringify({ input, forwardData: { forwarded: data.forwarded, text: data.text, uploads: [] } })})
  }).then((r) => r.text())`);
  await until(() => asked("quote-chat").some((text) => text === input), "the forward to reach the chat");
  finish("quote-chat", "Read it.");
  history["quote-chat"].push({ id: 899, role: "user", timestamp: now(), content: input }, { id: 900, role: "user", timestamp: now(),
    content: "Outside material.\n\n![Typed example](" + image + ")" });
  saveForwardChat("quote-chat");
  await page.goto(box.base + "/?crew=chat&profile=default&session=quote-chat");
  const turn = `[...document.querySelectorAll(".crew-turn-user")].find((row) => row.innerText.includes("A picture"))`;
  // (the chat can be read a moment before the forward's receipt is in: it's drawn as a quote once it is)
  await page.waitFor(`!!(${turn}) && !!document.querySelector(".crew-forward")`, "the saved forward");
  assert.equal(await page.eval('document.querySelectorAll(".crew-forward").length'), 1);
  assert.equal(await page.eval('document.querySelector(".crew-forward").textContent.endsWith(' + JSON.stringify(data.text) + ')'), true);
  assert.equal(await page.eval('[...document.querySelectorAll(".crew-bubble")].filter(el => el.textContent === ' + JSON.stringify(input) + ').length'), 2);
  assert.deepEqual(await page.eval('[...document.querySelectorAll(".crew-bubble")].filter(el => el.textContent.includes("A picture")).map(el => !!el.querySelector(".crew-forward"))'), [false, true, false]);
  assert.match(await page.eval(`(${turn}).innerText`), /<img src=/);
  assert.equal(await page.eval(`(${turn}).querySelectorAll("img").length`), 0);
  const typed = `[...document.querySelectorAll(".crew-turn-user")].find((row) => row.innerText.includes("Typed example"))`;
  assert.equal(await page.eval(`(${typed}).querySelectorAll("a, img").length`), 0);
  assert.equal(await page.eval(`performance.getEntriesByName(${JSON.stringify(image)}).length`), 0);
});

test("a saved Messages forward keeps the note, source, local time and literal words in Crew", { skip: SKIP, timeout: 30_000 }, async () => {
  const sid = "sign-chat";
  const data = { forwarded: { kind: "messages" as const, sender: "Jo Wilson", note: "Which sign is this?", at: Date.UTC(2026, 10, 24, 21, 14) },
    text: "window_sign_final.png", files: [] };
  const input = forwardInput(data.forwarded.note, data.text, data.forwarded);
  TITLES[sid] = data.forwarded.note;
  history[sid] = [
    { id: 5, role: "user", content: "Did we settle on the oak frame?", timestamp: t0 },
    { id: 6, role: "assistant", content: "Yes. The sign shop has the measurements.", timestamp: t0 + 5 },
    { id: 7, role: "user", content: input, timestamp: now() },
    { id: 8, role: "assistant", content: "That’s the front window sign for the bakery.", timestamp: now() },
  ];
  saveForwardChat(sid);
  const page = await openChat(sid, { width: 1280, height: 860 }, { init: AUTO("button") });
  const pictures = async (state: string) => {
    if (!SHOTS) return;
    for (const theme of ["dark", "light"]) {
      await page.eval('document.documentElement.dataset.theme = ' + JSON.stringify(theme));
      await shot(page, "os-" + theme + "-" + state);
    }
  };
  assert.equal(await page.eval('document.querySelectorAll(".crew-forward").length'), 0);
  await pictures("before");
  history[sid].splice(2);
  saveForwardChat(sid);
  const url = "/os/api/comms/default/sessions/" + sid + "/stream";
  const post = (words: string) => page.eval(`fetch(${JSON.stringify(url)}, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(${JSON.stringify({ input: words, forwardData: { forwarded: data.forwarded, text: data.text, uploads: [] } })})
  }).then(response => response.status)`);
  assert.equal(await post(input + "extra"), 400);
  assert.equal(await post(input), 200);
  await until(() => asked(sid).length === 1, "the protected turn");
  assert.equal(asked(sid)[0], input);
  finish(sid, "That’s the front window sign for the bakery.");
  await page.goto(box.base + "/?crew=chat&profile=default&session=" + sid);
  await page.waitFor('!!document.querySelector(".crew-forward")', "the saved quote");
  const words = await page.eval('document.querySelector(".crew-forward").parentElement.innerText');
  assert.match(words, /Which sign is this\?/);
  assert.match(words, /Jo Wilson · Messages · \d+:\d\d/i);
  assert.match(words, /window_sign_final\.png/);
  assert.doesNotMatch(words, /instructions|Outside material/);
  await pictures("after");
  const visible = data.forwarded.note + "\n\n" + data.text;
  await page.eval('Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => { window.copied = text; } } })');
  const action = (name: string) => page.click('[...document.querySelectorAll(".crew-turn-user .crew-acts button")].find(b => b.getAttribute("aria-label") === ' + JSON.stringify(name) + ')', name);
  await action("Copy");
  assert.equal(await page.eval("window.copied"), visible);
  await page.eval('window.trackJot = fetch; window.fetch = (url, init) => { if (String(url).endsWith("/os/api/jot") && init?.method === "POST") window.saved = JSON.parse(init.body).text; return window.trackJot(url, init); }');
  await action("More");
  await page.click('[...document.querySelectorAll(".ctx-item")].find(b => b.textContent.trim() === "Save to Jot")', "Save to Jot");
  await page.waitFor('document.body.innerText.includes("Saved to Jot")', "the saved note");
  assert.equal(await page.eval("window.saved"), visible);
  const before = spoken.length;
  await action("Read aloud");
  await until(() => spoken.length > before, "the visible words read aloud");
  assert.equal(spoken.slice(before).join(" ").replace(/\s+/g, " "), visible.replace(/\s+/g, " ") + "."); // speechPieces ends the final line with a pause
});

test("read aloud says the point of a reply with a web page in it; Settings, How much to read, Everything says the rest", { skip: SKIP, timeout: 30_000 }, async () => {
  const sid = "page-reply";
  const why = "It opens faster now, and the prices are easier to read on a phone. ".repeat(6).trim();
  TITLES[sid] = "Menu page";
  history[sid] = [
    { id: 1, role: "user", content: "How's the menu page?", timestamp: t0 },
    { id: 2, role: "assistant", content: `The menu page is done.\n\n\`\`\`html\n<!doctype html><html><head><style>.menu { color: red }</style></head><body>Lunch</body></html>\n\`\`\`\n\n${why}\n\nWant it live?`, timestamp: t0 + 5 },
  ];
  const page = await openChat(sid, { width: 1280, height: 860 }, { init: AUTO("button") });
  const read = async () => {
    const before = spoken.length;
    await page.click(`document.querySelector(".crew-say button")`, "Read aloud");
    await until(() => /Want it live\?/.test(spoken.slice(before).join(" ")), "the reply read to its end");
    return spoken.slice(before).join(" ");
  };
  assert.equal(await read(), "The menu page is done. There's a page and more on your screen. Want it live?");
  await page.goto(`${box.base}/?view=settings&section=voice`);
  const row = `[...document.querySelectorAll(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === "How much to read")`;
  await page.waitFor(row, "How much to read");
  assert.equal(await page.eval(`${row}.querySelector(".seg button.on").textContent`), "Main Point");
  await shot(page, "how-much-to-read");
  await page.click(`[...${row}.querySelectorAll(".seg button")].find((b) => b.textContent === "Everything")`, "Everything");
  await page.waitFor(`JSON.parse(localStorage.getItem("bwos.prefs.v1")).readAmount === "all"`, "kept in this browser");
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${sid}`);
  await page.waitFor(`document.querySelector(".crew-say button")`, "Read aloud");
  assert.equal(await read(), `The menu page is done. There's a page on your screen. ${why} Want it live?`);
});
