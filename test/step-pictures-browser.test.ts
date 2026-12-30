// A Crew step's pictures on screen (src/views/chat-steps.tsx, server/step-pictures.ts): a reply whose steps looked at and
// made pictures shows them as a row of small tiles under its folded line: the ones it made first, three that can be shown,
// then "+N" for the rest that can; one Hermes no longer keeps isn't a tile there, and says so in plain words under its own
// step. "+N" opens the steps (the keyboard's place moves to the line that opened them), and each step shows its own
// pictures larger, in their own shape, their room held before they're drawn. A picture on the web is a plain link line,
// its address without the query, and nothing on screen is a path or a file name. A long run folded to one line shows its
// run's pictures under that line. A picture a step makes while the reply is still streaming shows before the reply ends,
// though the stream's preview stops short of it and Hermes saves the step a moment after saying it's done. Desktop 1280
// and phone 390, light and dark. Made-up pictures and chats only.
// `npm test` runs it when Chrome is there and skips it when it isn't. BWOS_SHOTS=<folder> saves PNGs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess, work = "", cache = "", stateDb = "";
const streams = new Set<ServerResponse>();
const sse = (res: ServerResponse, event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const history: Record<string, any[]> = {};
const t0 = Date.now() / 1000 - 3600;
const call = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });
const looked = JSON.stringify({ success: true, analysis: "Seen." });

// a made-up picture: a coloured ground with a few shapes on it
const picture = (w: number, h: number, ground: string, shapes: string) => sharp({ create: { width: w, height: h, channels: 3, background: ground } })
  .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}">${shapes}</svg>`), top: 0, left: 0 }]).png().toBuffer();

function garden(p: (n: string) => string) {
  return [
    { id: 1, role: "user", content: "The tomato bed looks rough. What's wrong with it, and can you make a sign for it?", timestamp: t0 },
    { id: 2, role: "assistant", content: "Looking at the bed you sent.", tool_calls: [call("v1", "vision_analyze", { image_url: p("bed.png"), question: "What's wrong with these plants?" })], timestamp: t0 + 2 },
    { id: 3, role: "tool", tool_call_id: "v1", tool_name: "vision_analyze", content: looked, timestamp: t0 + 6 },
    { id: 4, role: "assistant", content: "", tool_calls: [call("v2", "vision_analyze", { image_url: join(cache, "img_5e1f00.jpg"), question: "And last week's?" })], timestamp: t0 + 7 },
    { id: 5, role: "tool", tool_call_id: "v2", tool_name: "vision_analyze", content: looked, timestamp: t0 + 9 },
    { id: 6, role: "assistant", content: "The lower leaves need a closer look. I'll make the sign too.",
      tool_calls: [call("g1", "tool_call", { calls: [{ name: "image_generate", arguments: JSON.stringify({ prompt: "a hand-painted garden sign: TOMATOES" }) }] })], timestamp: t0 + 10 },
    { id: 7, role: "tool", tool_call_id: "g1", tool_name: "image_generate", content: JSON.stringify({ success: true, image: p("sign.png"), model: "made-up" }), timestamp: t0 + 24 },
    { id: 8, role: "assistant", content: "", tool_calls: [call("v3", "vision_analyze", { image_url: p("leaf.png"), question: "Spots or pests?" })], timestamp: t0 + 25 },
    { id: 9, role: "tool", tool_call_id: "v3", tool_name: "vision_analyze", content: looked, timestamp: t0 + 29 },
    { id: 10, role: "assistant", content: "Checking the soil and the compost, and a reference photo of the pest.", tool_calls: [call("v4", "vision_analyze", { image_url: p("soil.png"), question: "Too wet?" })], timestamp: t0 + 30 },
    { id: 11, role: "tool", tool_call_id: "v4", tool_name: "vision_analyze", content: looked, timestamp: t0 + 33 },
    { id: 12, role: "assistant", content: "", tool_calls: [call("v5", "vision_analyze", { image_url: p("compost.png"), question: "Ready?" })], timestamp: t0 + 34 },
    { id: 13, role: "tool", tool_call_id: "v5", tool_name: "vision_analyze", content: looked, timestamp: t0 + 37 },
    { id: 14, role: "assistant", content: "", tool_calls: [call("v6", "vision_analyze", { image_url: "https://example.com/plants/aphids.jpg?token=made-up-123", question: "Match?" })], timestamp: t0 + 38 },
    { id: 15, role: "tool", tool_call_id: "v6", tool_name: "vision_analyze", content: looked, timestamp: t0 + 41 },
    { id: 16, role: "assistant", content: "Aphids on the lower leaves, and the soil's staying too wet. Spray the undersides with soapy water and water every other day. The sign is ready.", timestamp: t0 + 45 },
  ];
}
// five looks back to back: one run, folded to its line
function run(p: (n: string) => string) {
  const rows: any[] = [{ id: 1, role: "user", content: "Go through the five shelf photos.", timestamp: t0 }];
  ["bed.png", "leaf.png", "soil.png", "compost.png", "sign.png"].forEach((n, k) => {
    rows.push({ id: 2 + 2 * k, role: "assistant", content: "", tool_calls: [call(`r${k}`, "vision_analyze", { image_url: p(n), question: "What's here?" })], timestamp: t0 + 2 + 3 * k });
    rows.push({ id: 3 + 2 * k, role: "tool", tool_call_id: `r${k}`, tool_name: "vision_analyze", content: looked, timestamp: t0 + 4 + 3 * k });
  });
  rows.push({ id: 20, role: "assistant", content: "All five are fine.", timestamp: t0 + 20 });
  return rows;
}
// four looks: three tiles and "+1"
function four(p: (n: string) => string) {
  const rows: any[] = [{ id: 1, role: "user", content: "Check these four.", timestamp: t0 }];
  ["bed.png", "leaf.png", "soil.png", "compost.png"].forEach((n, k) => {
    rows.push({ id: 2 + 2 * k, role: "assistant", content: k === 2 ? "Halfway." : "", tool_calls: [call(`f${k}`, "vision_analyze", { image_url: p(n), question: "Fine?" })], timestamp: t0 + 2 + 3 * k });
    rows.push({ id: 3 + 2 * k, role: "tool", tool_call_id: `f${k}`, tool_name: "vision_analyze", content: looked, timestamp: t0 + 4 + 3 * k });
  });
  rows.push({ id: 20, role: "assistant", content: "All four are fine.", timestamp: t0 + 20 });
  return rows;
}
// a tall phone screenshot and a wide banner
function shapes(p: (n: string) => string) {
  return [
    { id: 1, role: "user", content: "Look at the phone screen and the banner.", timestamp: t0 },
    { id: 2, role: "assistant", content: "", tool_calls: [call("h1", "vision_analyze", { image_url: p("phone.png"), question: "What's on it?" })], timestamp: t0 + 2 },
    { id: 3, role: "tool", tool_call_id: "h1", tool_name: "vision_analyze", content: looked, timestamp: t0 + 5 },
    { id: 4, role: "assistant", content: "", tool_calls: [call("h2", "vision_analyze", { image_url: p("banner.png"), question: "Readable?" })], timestamp: t0 + 6 },
    { id: 5, role: "tool", tool_call_id: "h2", tool_name: "vision_analyze", content: looked, timestamp: t0 + 9 },
    { id: 6, role: "assistant", content: "Both read fine.", timestamp: t0 + 10 },
  ];
}

// a run of seven steps whose line wraps to two lines on a phone
function mixed(p: (n: string) => string) {
  const rows: any[] = [{ id: 1, role: "user", content: "Check the photos, the logs and the notes.", timestamp: t0 }];
  const steps: [string, unknown, string][] = [
    ["vision_analyze", { image_url: p("bed.png") }, looked], ["vision_analyze", { image_url: p("leaf.png") }, looked], ["vision_analyze", { image_url: p("soil.png") }, looked],
    ["terminal", { command: "tail -n 20 garden.log" }, JSON.stringify({ output: "ok", exit_code: 0 })], ["terminal", { command: "df -h" }, JSON.stringify({ output: "", error: "no such disk" })],
    ["read_file", { path: "/srv/notes/watering.md" }, "water every other day"], ["read_file", { path: "/srv/notes/pests.md" }, "aphids: soapy water"],
  ];
  steps.forEach(([name, args, out], k) => {
    rows.push({ id: 2 + 2 * k, role: "assistant", content: "", tool_calls: [call(`m${k}`, name, args)], timestamp: t0 + 2 + 3 * k });
    rows.push({ id: 3 + 2 * k, role: "tool", tool_call_id: `m${k}`, tool_name: name, content: out, timestamp: t0 + 4 + 3 * k });
  });
  rows.push({ id: 30, role: "assistant", content: "Done.", timestamp: t0 + 30 });
  return rows;
}
// a run of twelve pictures, each its own large picture once opened: only those near the screen are fetched
function many(p: (n: string) => string) {
  const rows: any[] = [{ id: 1, role: "user", content: "Go through all twelve.", timestamp: t0 }];
  for (let k = 0; k < 12; k++) {
    rows.push({ id: 2 + 2 * k, role: "assistant", content: "", tool_calls: [call(`n${k}`, "vision_analyze", { image_url: p(`many-${k}.png`) })], timestamp: t0 + 2 + 3 * k });
    rows.push({ id: 3 + 2 * k, role: "tool", tool_call_id: `n${k}`, tool_name: "vision_analyze", content: looked, timestamp: t0 + 4 + 3 * k });
  }
  rows.push({ id: 40, role: "assistant", content: "All twelve are fine.", timestamp: t0 + 40 });
  return rows;
}
// one it looked at, then made again in the same place; a small one; and a page's picture with a long address
function redo(p: (n: string) => string) {
  return [
    { id: 1, role: "user", content: "Fix the sign.", timestamp: t0 },
    { id: 2, role: "assistant", content: "", tool_calls: [call("d1", "vision_analyze", { image_url: p("redo.png") })], timestamp: t0 + 1 },
    { id: 3, role: "tool", tool_call_id: "d1", tool_name: "vision_analyze", content: looked, timestamp: t0 + 2 },
    { id: 4, role: "assistant", content: "", tool_calls: [call("d2", "image_generate", { prompt: "the sign, fixed" })], timestamp: t0 + 3 },
    { id: 5, role: "tool", tool_call_id: "d2", tool_name: "image_generate", content: JSON.stringify({ success: true, image: p("redo.png") }), timestamp: t0 + 9 },
    { id: 6, role: "assistant", content: "", tool_calls: [call("d3", "vision_analyze", { image_url: p("tiny.png") })], timestamp: t0 + 10 },
    { id: 7, role: "tool", tool_call_id: "d3", tool_name: "vision_analyze", content: looked, timestamp: t0 + 11 },
    { id: 8, role: "assistant", content: "", tool_calls: [call("d4", "vision_analyze", { image_url: "https://images.example-garden-supply.com/catalogue/2026/spring/tomato-cages/heavy-duty-galvanised-steel-cage-180cm.jpg?sig=made-up" })], timestamp: t0 + 12 },
    { id: 9, role: "tool", tool_call_id: "d4", tool_name: "vision_analyze", content: looked, timestamp: t0 + 13 },
    { id: 10, role: "assistant", content: "Fixed.", timestamp: t0 + 14 },
  ];
}
// four looks, the last at a picture that can't be shown, whose answer comes late
function late(p: (n: string) => string) {
  const rows: any[] = [{ id: 1, role: "user", content: "And these four.", timestamp: t0 }];
  ["bed.png", "leaf.png", "soil.png", ".ssh/late.png"].forEach((n, k) => {
    rows.push({ id: 2 + 2 * k, role: "assistant", content: k === 2 ? "Halfway." : "", tool_calls: [call(`l${k}`, "vision_analyze", { image_url: p(n) })], timestamp: t0 + 2 + 3 * k });
    rows.push({ id: 3 + 2 * k, role: "tool", tool_call_id: `l${k}`, tool_name: "vision_analyze", content: looked, timestamp: t0 + 4 + 3 * k });
  });
  rows.push({ id: 20, role: "assistant", content: "Done.", timestamp: t0 + 20 });
  return rows;
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-pics-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  work = join(box.dir, "work");
  mkdirSync(work, { recursive: true });
  const p = (n: string) => join(work, n);
  const home = join(box.dir, "home"), hh = join(home, ".hermes");
  cache = join(hh, "cache", "images"); // Hermes cleared it; nothing captured it
  mkdirSync(hh, { recursive: true });
  writeFileSync(p("bed.png"), await picture(640, 480, "#5b4632", `<rect x="0" y="300" width="640" height="180" fill="#3d2c1e"/>${[80, 240, 400, 560].map((x) => `<rect x="${x - 6}" y="120" width="12" height="190" fill="#3f7a35"/><circle cx="${x}" cy="130" r="46" fill="#4f9a3f"/><circle cx="${x + 18}" cy="200" r="14" fill="#c8402c"/>`).join("")}`));
  writeFileSync(p("sign.png"), await picture(600, 400, "#e9dfc8", `<rect x="40" y="60" width="520" height="220" fill="#8a5a2b"/><rect x="60" y="80" width="480" height="180" fill="#f3e7cc"/><rect x="290" y="280" width="20" height="120" fill="#6e4520"/><text x="300" y="195" font-size="64" font-family="Georgia, serif" text-anchor="middle" fill="#2f5d2a">TOMATOES</text>`));
  writeFileSync(p("leaf.png"), await picture(480, 480, "#2e5a28", `<ellipse cx="240" cy="240" rx="200" ry="120" fill="#6aa84f" transform="rotate(-25 240 240)"/>${[[180, 200], [260, 260], [300, 190], [210, 290]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="7" fill="#d8e6a0"/>`).join("")}`));
  writeFileSync(p("soil.png"), await picture(640, 360, "#3a2a1c", `${Array.from({ length: 30 }, (_, i) => `<circle cx="${(i * 97) % 640}" cy="${(i * 53) % 360}" r="${4 + (i % 5)}" fill="#24190f"/>`).join("")}`));
  writeFileSync(p("compost.png"), await picture(400, 600, "#4a3b22", `<rect x="40" y="100" width="320" height="460" fill="#2d2416"/>${Array.from({ length: 20 }, (_, i) => `<rect x="${60 + (i * 37) % 280}" y="${130 + (i * 61) % 400}" width="22" height="8" fill="#a98b4f"/>`).join("")}`));
  writeFileSync(p("phone.png"), await picture(390, 845, "#1d2733", `<rect x="0" y="0" width="390" height="60" fill="#2c3a4a"/>${[120, 260, 400, 540, 680].map((y) => `<rect x="24" y="${y}" width="342" height="100" fill="#3b4d61"/>`).join("")}`));
  writeFileSync(p("banner.png"), await picture(1200, 300, "#f0e6cf", `<rect x="0" y="0" width="1200" height="300" fill="#2f5d2a"/><text x="600" y="190" font-size="120" font-family="Georgia, serif" text-anchor="middle" fill="#f0e6cf">FRESH TOMATOES</text>`));
  writeFileSync(p("made-live.png"), await picture(500, 500, "#203040", `<circle cx="250" cy="250" r="180" fill="#c8402c"/><text x="250" y="270" font-size="60" font-family="Georgia, serif" text-anchor="middle" fill="#fff">LIVE</text>`));
  writeFileSync(p("redo.png"), await picture(600, 400, "#f3e7cc", `<text x="300" y="220" font-size="70" font-family="Georgia, serif" text-anchor="middle" fill="#2f5d2a">FIXED</text>`));
  writeFileSync(p("tiny.png"), await picture(120, 80, "#c8402c", `<circle cx="60" cy="40" r="24" fill="#f3e7cc"/>`));
  for (let k = 0; k < 12; k++) writeFileSync(p(`many-${k}.png`), await picture(800, 600, ["#5b4632", "#2e5a28", "#3a2a1c", "#203040"][k % 4], `<text x="400" y="330" font-size="160" font-family="Georgia, serif" text-anchor="middle" fill="#f3e7cc">${k + 1}</text>`));
  mkdirSync(p(".ssh"), { recursive: true });
  writeFileSync(p(".ssh/late.png"), await picture(100, 100, "#000000", ""));
  // every picture is older than the steps that name it (one written after its step isn't kept)
  for (const f of readdirSync(work, { recursive: true }) as string[]) utimesSync(p(f), t0 - 600, t0 - 600);
  history["garden-pictures"] = garden(p);
  history["shelf-run"] = run(p);
  history["four-looks"] = four(p);
  history["two-shapes"] = shapes(p);
  history["live-made"] = [];
  history["live-steady"] = [];
  history["live-open"] = [];
  history["mixed-run"] = mixed(p);
  history["many-pictures"] = many(p);
  history["redo-sign"] = redo(p);
  history["late-hidden"] = late(p);
  // Hermes' own database, as the history shows it: the route finds a step's picture there
  stateDb = join(hh, "state.db");
  const db = new DatabaseSync(stateDb);
  db.exec(`create table sessions (id text primary key, source text not null, title text, started_at real not null, parent_session_id text, end_reason text);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text);`);
  for (const [sid, rows] of Object.entries(history)) {
    db.prepare("insert into sessions (id, source, started_at) values (?, 'api_server', ?)").run(sid, t0);
    for (const r of rows) db.prepare("insert into messages (session_id, role, content, tool_calls, tool_call_id, tool_name, timestamp) values (?, ?, ?, ?, ?, ?, ?)")
      .run(sid, r.role, r.content, r.tool_calls ? JSON.stringify(r.tool_calls) : null, r.tool_call_id ?? null, r.tool_name ?? null, r.timestamp);
  }
  db.close();

  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (req.method === "POST" && /^\/api\/sessions\/live-[a-z]+\/chat\/stream$/.test(url.pathname)) {
      req.resume();
      res.writeHead(200, { "content-type": "text/event-stream" });
      streams.add(res);
      res.on("close", () => streams.delete(res));
      sse(res, "run.started", { run_id: "run-live" });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) return res.end(JSON.stringify({ data: history[decodeURIComponent(msgs[1])] ?? [] }));
    if (url.pathname === "/api/sessions" && req.method === "GET") {
      return res.end(JSON.stringify({ data: [
        { id: "garden-pictures", title: "Tomato bed", source: "api_server", started_at: t0, last_activity_at: t0 + 45 },
        { id: "shelf-run", title: "Shelf photos", source: "api_server", started_at: t0, last_activity_at: t0 + 20 },
        { id: "four-looks", title: "Four looks", source: "api_server", started_at: t0, last_activity_at: t0 + 20 },
        { id: "two-shapes", title: "Two shapes", source: "api_server", started_at: t0, last_activity_at: t0 + 10 },
        ...["live-made", "live-steady", "live-open"].map((id) => ({ id, title: id, source: "api_server", started_at: t0, last_activity_at: t0 })),
        ...["mixed-run", "many-pictures", "redo-sign", "late-hidden"].map((id) => ({ id, title: id, source: "api_server", started_at: t0, last_activity_at: t0 + 30 })),
      ] }));
    }
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: hh, BWOS_HERMES_HOME: hh, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  for (const r of streams) r.destroy();
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

type Size = { name: string; width: number; height: number; phone: boolean; theme: "dark" | "light" };
const SIZES: Size[] = [
  { name: "desktop-1280-dark", width: 1280, height: 860, phone: false, theme: "dark" },
  { name: "desktop-1280-light", width: 1280, height: 860, phone: false, theme: "light" },
  { name: "phone-390-dark", width: 390, height: 844, phone: true, theme: "dark" },
  { name: "phone-390-light", width: 390, height: 844, phone: true, theme: "light" },
];

async function open(size: Size, session: string, init?: string) {
  const page = await chrome!.newPage({ width: size.width, height: size.height }, { mobile: size.phone });
  if (size.phone) await page.touchOnly();
  if (init) await page.init(init);
  await page.init(`try { const k = "bwos.prefs.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.theme = ${JSON.stringify(size.theme)}; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default&session=${session}`);
  // a chat with nothing in it yet has no steps to wait for: it's ready once its (empty) history has come and the page
  // has stopped saying it's loading. Until then Enter sends nothing (the chat box says it's reconnecting), which is
  // what the streaming test did on a slow machine before 2026-12-10.
  const ready = session.startsWith("live-")
    ? `performance.getEntriesByType("resource").some((e) => e.name.includes("/sessions/${session}/messages") && e.responseEnd > 0) && ![...document.querySelectorAll(".crew-following")].some((x) => /Loading this chat/.test(x.textContent))`
    : `document.querySelector(".chat-steps")`;
  await page.waitFor(`document.querySelector(".composer-bar") && ${ready}`, "the chat and its steps", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.settle();
  return page;
}
const STEPS = `document.querySelector(".crew-turn-assistant .chat-steps")`;
const toSteps = (page: Page, sel = STEPS, gap = 60) => page.eval(`(() => { const sc = document.querySelector(".studio-grid"), el = ${sel}; sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - ${gap}; })()`);
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const loaded = (sel: string, n: number) => `(() => { const i = [...document.querySelectorAll(${JSON.stringify(sel)})]; return i.length === ${n} && i.every((x) => x.complete && x.naturalWidth > 0); })()`;

// on screen: no local path, tool name or token (the web picture's own address, shown as a link, ends in .jpg); in a tile's
// tooltip or name, no file name either
const PATHLIKE = () => new RegExp(`${work.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|\\.hermes|img_5e1f00|tool_call|image_generate|vision_analyze|token=`);
const FILELIKE = () => new RegExp(`${PATHLIKE().source}|\\.png|\\.jpg|bed|sign|leaf|soil|compost`);
const titles = (sel: string) => `[...${sel}].map((e) => [e.getAttribute("title"), e.getAttribute("aria-label")]).flat().filter(Boolean).join(" | ")`;

for (const size of SIZES) {
  test(`${size.name}: a reply's pictures under its folded line, made first, then under each step; one that's gone says so under its step`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await open(size, "garden-pictures");
    assert.equal(await page.eval(`document.documentElement.dataset.theme`), size.theme);
    await toSteps(page);
    // folded: the sign it made first, then the first two looks that can be shown (the cleared one isn't a tile here), then
    // "+2" for the two more that can (six picture files; the seventh step's web address isn't a tile)
    await page.waitFor(loaded(".chat-steps .cs-strip img", 3), "the strip's pictures", 15_000);
    const folded = await page.eval<any>(`(() => { const el = ${STEPS}, strip = el.querySelector(".cs-strip"); return {
      head: el.querySelector(".cs-head").textContent.trim(), expanded: el.querySelector(".cs-head").getAttribute("aria-expanded"),
      kids: [...strip.children].map((c) => c.classList.contains("none") ? "gone" : c.tagName === "A" ? "pic" : c.textContent),
      names: [...strip.querySelectorAll("a.cs-shot")].map((a) => a.getAttribute("aria-label")),
      sizes: [...strip.children].map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }),
      more: (() => { const m = strip.querySelector(".cs-strip-more"), cs = getComputedStyle(m); return { font: cs.fontFamily, nums: cs.fontVariantNumeric, bg: cs.backgroundColor }; })(),
      words: getComputedStyle(document.body).fontFamily,
      raised: getComputedStyle(document.documentElement).getPropertyValue("--bg-3").trim(),
      href: strip.querySelector("a.cs-shot").getAttribute("href"), target: strip.querySelector("a.cs-shot").target,
      above: Math.round(strip.getBoundingClientRect().top - el.querySelector(".cs-head > span").getBoundingClientRect().bottom),
      rows: el.querySelectorAll(".cs-row").length, underHead: el.querySelector(".cs-head").nextElementSibling === strip }; })()`);
    assert.equal(folded.head, "Worked for 45 s · 7 steps");
    assert.equal(folded.expanded, "false");
    assert.deepEqual(folded.kids, ["pic", "pic", "pic", "+2"], "what it made first, then two it looked at, then +2; the cleared one isn't a tile here");
    assert.deepEqual(folded.names, ["Image it made", "Image it looked at", "Image it looked at"], "plain words for what the step did, never a file name");
    assert.ok(folded.sizes.every(([w, h]: number[]) => w === 60 && h === 60), `square 60 tiles, "+N" the same: ${JSON.stringify(folded.sizes)}`);
    assert.equal(folded.more.font, folded.words, "\"+2\" in the page's own letters, its figures lined up");
    assert.match(folded.more.nums, /tabular-nums/);
    // (a finger: the strip sits clear of the line's tap area, about 13 under its words; a mouse: about 6)
    if (size.phone) assert.ok(folded.above >= 9 && folded.above <= 16, `about 13 between the line's words and the strip: ${folded.above}`);
    else assert.ok(folded.above >= 4 && folded.above <= 8, `about 6 between the line's words and the strip: ${folded.above}`);
    const tap = await page.eval<any>(`(() => { const el = ${STEPS}, h = el.querySelector(".cs-head").getBoundingClientRect(), t = el.querySelector(".cs-strip > *").getBoundingClientRect(); return { headBottom: h.bottom, tileTop: t.top }; })()`);
    assert.ok(tap.tileTop >= tap.headBottom - 0.5, `the tile and the line's own tap area don't overlap: ${JSON.stringify(tap)}`);
    assert.equal(folded.underHead, true, "right under the reply's line, before her notes");
    assert.equal(folded.rows, 0, "the steps themselves stay folded");
    assert.match(folded.href, /^\/os\/api\/comms\/default\/sessions\/garden-pictures\/step-picture\?path=/);
    assert.equal(folded.target, "", "a click opens the picture in the shared viewer, never a new tab");
    const tile = `${STEPS}.querySelector(".cs-strip a.cs-shot")`;
    const viewer = `document.querySelector(".chat-media-host .media-viewer")`;
    if (size.phone) await page.tap(tile); else await page.mouse(tile);
    await page.waitFor(`(() => {
      const img = ${viewer}?.querySelector(".mv-item img");
      return img?.complete && img.naturalWidth > 0 && img.getAttribute("src") === ${JSON.stringify(folded.href)};
    })()`, "the selected picture in the shared viewer");
    const close = `${viewer}.querySelector(".mv-close")`;
    if (size.phone) await page.tap(close); else await page.mouse(close);
    await page.waitFor(`!${viewer} && document.activeElement === ${tile}`, "focus back on the thumbnail after closing the viewer");
    // The full picture is also available at the link itself.
    const big = await page.eval<any>(`fetch(${STEPS}.querySelector(".cs-strip a.cs-shot").href).then(async (r) => ({ status: r.status, type: r.headers.get("content-type"), n: (await r.arrayBuffer()).byteLength }))`);
    assert.deepEqual({ status: big.status, type: big.type }, { status: 200, type: "image/png" });
    assert.ok(big.n > 1000);
    await shot(page, `${size.name}-1-folded`);

    // "+2" opens the steps: each step with its pictures, larger; the keyboard's place moves to the reply's line
    await page.eval(`${STEPS}.querySelector(".cs-strip-more").focus()`);
    await page.press("Enter");
    await page.waitFor(`${STEPS}.querySelector(".cs-head").getAttribute("aria-expanded") === "true"`, "the steps open");
    assert.equal(await page.eval(`document.activeElement === ${STEPS}.querySelector(".cs-head")`), true, "focus on the line that opened them, not lost with the button");
    // On a phone the last pictures only start loading when scrolled near the screen.
    if (size.phone) await toSteps(page, `[...${STEPS}.querySelectorAll(".cs-step")][3]`, 20);
    await page.waitFor(loaded(".chat-steps .cs-shots img", 5), "every step's pictures", 15_000);
    const shown = await page.eval<any>(`(() => { const el = ${STEPS}; return {
      strip: !!el.querySelector(".cs-strip"),
      steps: [...el.querySelectorAll(".cs-step")].map((s) => [s.querySelector(".cs-title").textContent, s.querySelectorAll(".cs-shots a.cs-shot").length + s.querySelectorAll(".cs-shots .cs-shot.none").length, s.querySelectorAll(".cs-weblink").length]),
      gone: el.querySelector(".cs-shots .cs-shot.none").innerText.trim(),
      goneIcon: !!el.querySelector(".cs-shots .cs-shot.none svg.lucide-clock"),
      web: (() => { const w = el.querySelector(".cs-weblink"); return { text: w.innerText.replace(/\\s+/g, " ").trim(), href: w.querySelector("a").href, rel: w.querySelector("a").rel }; })(),
      bigH: Math.round(el.querySelector(".cs-shots a.cs-shot img").getBoundingClientRect().height),
      indents: [...el.querySelectorAll(".cs-step")].filter((s) => s.querySelector(".cs-shots")).map((s) => Math.round(s.querySelector(".cs-shots").firstElementChild.getBoundingClientRect().left - s.querySelector(".cs-title").getBoundingClientRect().left)),
      words: el.innerText,
      overflow: document.documentElement.scrollWidth - innerWidth, scroller: (() => { const s = document.querySelector(".studio-grid"); return s.scrollWidth - s.clientWidth; })() }; })()`);
    assert.equal(shown.strip, false, "with the steps showing, the row under the line goes: each picture is under its own step");
    assert.deepEqual(shown.steps, [
      ["Looked at an image", 1, 0], ["Looked at an image", 1, 0], ["Made an image", 1, 0], ["Looked at an image", 1, 0],
      ["Looked at an image", 1, 0], ["Looked at an image", 1, 0], ["Looked at an image", 0, 1],
    ], "the bridged call reads as the image it made; the cleared one keeps its box; the web picture is a link line");
    assert.equal(shown.gone, "This image isn't kept any more");
    assert.equal(shown.goneIcon, true, "a clock, no slash");
    assert.equal(shown.web.text, "Image on the web example.com/plants/aphids.jpg", "the address without its query");
    assert.equal(shown.web.href, "https://example.com/plants/aphids.jpg");
    assert.match(shown.web.rel, /noreferrer/);
    assert.ok(shown.bigH > 60 && shown.bigH <= (size.phone ? 320 : 360), `under a step, larger than the strip and no taller than its cap: ${shown.bigH}`);
    assert.ok(shown.indents.every((d: number) => Math.abs(d) <= 1), `each step's pictures start at its words' left edge: ${shown.indents}`);
    assert.doesNotMatch(shown.words, PATHLIKE(), "no path, file name, tool name or token on screen");
    assert.doesNotMatch(await page.eval<string>(titles(`${STEPS}.querySelectorAll(".cs-shot, .cs-strip-more")`)), FILELIKE(), "nor in a tile's tooltip or name");
    assert.ok(shown.overflow <= 0 && shown.scroller <= 0, `nothing slides sideways: ${shown.overflow}, ${shown.scroller}`);
    // nothing was ever asked of the web address
    assert.deepEqual(await page.eval(`performance.getEntriesByType("resource").filter((e) => e.name.includes("example.com")).map((e) => e.name)`), []);
    await toSteps(page, `${STEPS}.querySelector(".cs-step")`, 20);
    await shot(page, `${size.name}-2-open`);
    await toSteps(page, `[...${STEPS}.querySelectorAll(".cs-step")][2]`, 20);
    await shot(page, `${size.name}-3-made`);
    await toSteps(page, `[...${STEPS}.querySelectorAll(".cs-step")][5]`, 20);
    await shot(page, `${size.name}-4-web-link`);
    // folded and opened again: no picture's bytes are fetched again, however often it's drawn
    await page.eval(`performance.clearResourceTimings()`);
    await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
    await page.waitFor(`!!${STEPS}.querySelector(".cs-strip")`, "folded again");
    await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
    // On a phone the last pictures only start loading when scrolled near the screen.
    if (size.phone) await toSteps(page, `[...${STEPS}.querySelectorAll(".cs-step")][3]`, 20);
    await page.waitFor(loaded(".chat-steps .cs-shots img", 5), "every step's pictures again", 15_000);
    const fetched = await page.eval<string[]>(`performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/step-picture?") && !n.includes("check=1"))`);
    assert.deepEqual(fetched, [], "drawn again from what the page already has");
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

for (const size of [SIZES[0], SIZES[2]]) {
  test(`${size.name}: four pictures are three tiles and "+1"; opened, a tall phone screenshot and a wide banner keep their shape`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await open(size, "four-looks");
    await toSteps(page);
    await page.waitFor(loaded(".chat-steps .cs-strip img", 3), "the strip", 15_000);
    assert.deepEqual(await page.eval(`[...${STEPS}.querySelector(".cs-strip").children].map((c) => c.tagName === "A" ? "pic" : c.textContent)`), ["pic", "pic", "pic", "+1"]);
    assert.equal(await page.eval(`${STEPS}.querySelector(".cs-strip-more").getAttribute("aria-label")`), "Show the steps and 1 more image");
    await page.close();

    const two = await open(size, "two-shapes");
    await two.eval(`${STEPS}.querySelector(".cs-head").click()`);
    await two.waitFor(loaded(".chat-steps .cs-shots img", 2), "both pictures", 15_000);
    const r = await two.eval<any>(`[...${STEPS}.querySelectorAll(".cs-shots a.cs-shot")].map((a) => { const b = a.getBoundingClientRect(), i = a.querySelector("img"); return { w: b.width, h: b.height, nat: i.naturalWidth / i.naturalHeight, col: a.closest(".cs-shots").getBoundingClientRect().width }; })`);
    const cap = size.phone ? 320 : 360;
    const [tall, wide] = r;
    assert.ok(Math.abs(tall.w / tall.h - tall.nat) < 0.02 && Math.round(tall.h) <= cap && Math.round(tall.h) >= cap - 1, `the tall one: its shape, ${cap} tall: ${JSON.stringify(tall)}`);
    assert.ok(Math.abs(wide.w / wide.h - wide.nat) < 0.02 && wide.w <= Math.min(560, wide.col) + 0.5, `the wide one: its shape, no wider than 560 or the column: ${JSON.stringify(wide)}`);
    await toSteps(two, `${STEPS}.querySelector(".cs-step")`, 20);
    await shot(two, `${size.name}-6-tall-and-wide`);
    assert.deepEqual(two.errors, []);
    await two.close();
  });
}

test("a picture made while the reply is still streaming shows before it ends, though the preview stops short of it and Hermes saves the step a moment later", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(SIZES[0], "live-made");
  await page.fill(`document.querySelector(".composer textarea")`, "Make a sign for the stall");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".crew-turn-assistant")`, "the reply under way");
  const until = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); };
  await until(() => streams.size > 0);
  const [res] = [...streams];
  const made = join(work, "made-live.png");
  // as Hermes v0.23.6 streams a turn: no call id on a step's events, the finish's preview cut short of the picture; the
  // call is saved before it starts and the result before it says it's done
  const bridged = { calls: [{ name: "image_generate", arguments: JSON.stringify({ prompt: "a stall sign" }) }] };
  const db = new DatabaseSync(stateDb);
  try {
    db.prepare("insert into messages (session_id, role, content, timestamp) values ('live-made', 'user', 'Make a sign for the stall', ?)").run(Date.now() / 1000);
    db.prepare("insert into messages (session_id, role, content, tool_calls, timestamp) values ('live-made', 'assistant', '', ?, ?)").run(JSON.stringify([call("live1", "tool_call", bridged)]), Date.now() / 1000);
    sse(res, "tool.started", { tool_name: "tool_call", preview: "a stall sign", args: bridged });
    await new Promise((r) => setTimeout(r, 300));
    db.prepare("insert into messages (session_id, role, content, tool_call_id, tool_name, timestamp) values ('live-made', 'tool', ?, 'live1', 'image_generate', ?)").run(JSON.stringify({ success: true, image: made }), Date.now() / 1000 + 1);
  } finally { db.close(); }
  sse(res, "tool.completed", { tool_name: "tool_call", preview: '{"success": true, "ima', args: null });
  sse(res, "assistant.delta", { delta: "Here's the sign." });
  await page.waitFor(`(() => { const el = document.querySelector(".crew-turn-assistant .chat-steps"); return el && /Working for/.test(el.querySelector(".cs-head")?.textContent ?? "") && [...el.querySelectorAll(".cs-strip img, .cs-shots img")].some((i) => i.complete && i.naturalWidth > 0); })()`, "the made picture while the reply is still being written", 15_000);
  const label = await page.eval(`document.querySelector(".crew-turn-assistant .chat-steps a.cs-shot").getAttribute("aria-label")`);
  assert.equal(label, "Image it made");
  await shot(page, "desktop-1280-dark-7-live-made");
  sse(res, "run.completed", {});
  res.end();
  assert.deepEqual(page.errors, []);
  await page.close();
});

// with a recording from his phone: the steps of a reply being written opened and closed again at every
// pause between two of them ("it expands then collapses then expands and collapses"). T3 Code's way instead: the steps
// between two things the agent says are one line that changes in place, it opens only when it's tapped, and what the agent
// says stays. Every frame is measured, so a list that opens for a moment is caught.
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function liveTurn(size: Size, session: string) {
  const before = new Set(streams);
  const page = await open(size, session);
  await page.fill(`document.querySelector(".composer textarea")`, "Check the app on my phone");
  await page.press("Enter");
  await page.waitFor(`document.querySelector(".crew-turn-assistant")`, "the reply under way");
  for (let i = 0; i < 100 && ![...streams].some((s) => !before.has(s)); i++) await pause(50);
  const res = [...streams].find((s) => !before.has(s))!;
  const step = async (name: string, args: object, ms = 60) => {
    sse(res, "tool.started", { tool_name: name, preview: "", args });
    await pause(ms);
    sse(res, "tool.completed", { tool_name: name, preview: "ok", args: null });
    await pause(120); // the pause between two steps, where the list used to fold
  };
  return { page, res, step };
}
const FRAMES = `(() => { window.__frames = []; const f = () => { const el = document.querySelector(".crew-turn-assistant .chat-steps"), line = document.querySelector(".crew-turn-assistant .crew-working");
  if (el) window.__frames.push({ h: Math.round(el.getBoundingClientRect().height + (line ? line.getBoundingClientRect().height : 0)), rows: el.querySelectorAll(".cs-row").length, open: el.querySelectorAll(".cs-sub").length }); requestAnimationFrame(f); }; requestAnimationFrame(f); })()`;
const STEPS_TODAY: [string, object][] = [["skill_view", { name: "bw-app-release" }], ["skill_view", { name: "kb-search" }], ["terminal", { command: "git status -sb" }], ["session_search", {}], // (nothing said about it: its line is as tall as the others)
  ["terminal", { command: "df -h" }], ["read_file", { path: "/srv/notes/AGENTS.md" }], ["terminal", { command: "uptime" }]];

for (const size of [SIZES[2], SIZES[0]]) test(`${size.name}: a reply being written is one steady line of steps; what the agent says stays, and the steps go at once at the end`, { skip: SKIP, timeout: 120_000 }, async () => {
  const { page, res, step } = await liveTurn(size, "live-steady");
  await step(...STEPS_TODAY[0]);
  await page.waitFor(`${STEPS}?.querySelector(".cs-row")`, "the first step");
  await page.eval(FRAMES);
  for (const s of STEPS_TODAY.slice(1)) await step(...s);
  const frames = await page.eval<{ h: number; rows: number; open: number }[]>(`window.__frames`);
  assert.ok(frames.length > 20, `frames watched: ${frames.length}`);
  assert.deepEqual([...new Set(frames.map((f) => `${f.rows} row, ${f.open} open`))], ["1 row, 0 open"], "one line all the way through seven steps");
  const hs = frames.map((f) => f.h);
  assert.ok(Math.max(...hs) - Math.min(...hs) <= 1, `nothing under it moves: ${Math.min(...hs)} to ${Math.max(...hs)} px`);
  // between two steps it says the last one, and that the agent is still at it
  const gap = await page.eval<any>(`({ title: ${STEPS}.querySelector(".cs-title").textContent, about: ${STEPS}.querySelector(".cs-about").textContent, going: ${STEPS}.querySelectorAll(".cs-going").length, working: document.querySelectorAll(".crew-working").length })`);
  assert.deepEqual(gap, { title: "Ran a command", about: "uptime", going: 1, working: 0 });
  sse(res, "tool.started", { tool_name: "read_file", args: { path: "/srv/notes/today.md" } });
  await page.waitFor(`${STEPS}.querySelector(".cs-title").textContent === "Reading a file"`, "the step under way, in the same line");
  await shot(page, `${size.name}-9-live-line`);
  sse(res, "tool.completed", { tool_name: "read_file", preview: "ok" });

  // words streamed first and then moved between the steps (Hermes says so after them) don't move on screen
  const said = "The app reaches the lock screen, then goes black. Checking what happens around unlock.";
  sse(res, "assistant.delta", { delta: said });
  const at = (sel: string) => `(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].at(-1); if (!el) return null; const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(), a = ${STEPS}.getBoundingClientRect(), cs = getComputedStyle(el.querySelector("p") ?? el); return { top: Math.round(b.top - a.top), size: cs.fontSize, color: cs.color }; })()`;
  await page.waitFor(`document.querySelector(".crew-turn-assistant .crew-reply-body")?.textContent.includes("around unlock")`, "the words as they stream");
  const streamed = await page.eval<any>(at(".crew-turn-assistant .crew-reply-body"));
  sse(res, "assistant.commentary", { text: said, already_streamed: true });
  await page.waitFor(`${STEPS}.querySelector(".cs-note")`, "the words between the steps");
  const kept = await page.eval<any>(at(".crew-turn-assistant .chat-steps .cs-note"));
  assert.deepEqual([kept.size, kept.color], [streamed.size, streamed.color], "the same letters");
  assert.ok(Math.abs(kept.top - streamed.top) <= 3, `in the same place: ${streamed.top} to ${kept.top}`);
  assert.match(await page.eval<string>(`${STEPS}.querySelector(".cs-runline .cs-title").textContent`), /^Ran 3 commands, checked 2 skills and 3 other steps$/, "the steps before them add up to one line");

  for (const s of STEPS_TODAY.slice(2, 5)) await step(...s);
  assert.equal(await page.eval(`${STEPS}.querySelectorAll(".cs-list > .cs-run").length`), 2, "a second line for the steps after the words");
  await shot(page, `${size.name}-9-live-two-lines`);
  sse(res, "assistant.delta", { delta: "Found it: the app waits for a fingerprint it already has." });
  sse(res, "run.completed", {});
  res.end();
  await page.waitFor(`/^Worked for .* · 11 steps$/.test(${STEPS}.querySelector(".cs-head").textContent.trim())`, "the reply done");
  const done = await page.eval<any>(`({ rows: ${STEPS}.querySelectorAll(".cs-row").length, note: ${STEPS}.querySelector(".cs-note").textContent.trim(), answer: document.querySelector(".crew-turn-assistant .crew-reply-body").textContent.trim() })`);
  assert.deepEqual(done, { rows: 0, note: said, answer: "Found it: the app waits for a fingerprint it already has." }, "the steps fold at once; the words stay");
  await shot(page, `${size.name}-9-live-done`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone 390: a live line tapped open stays open through the pauses and the next steps, and closes on a tap; its pictures sit two across", { skip: SKIP, timeout: 120_000 }, async () => {
  const { page, res, step } = await liveTurn(SIZES[2], "live-open");
  for (const s of STEPS_TODAY.slice(0, 3)) await step(...s);
  await page.eval(`${STEPS}.querySelector(".cs-runline").click()`);
  await page.waitFor(`${STEPS}.querySelectorAll(".cs-sub .cs-step").length === 3`, "its steps");
  await page.eval(FRAMES);
  for (const s of STEPS_TODAY.slice(3, 6)) await step(...s);
  assert.deepEqual(await page.eval(`[...new Set(window.__frames.map((f) => f.open))]`), [1], "open all along");
  assert.equal(await page.eval(`${STEPS}.querySelectorAll(".cs-sub .cs-step").length`), 6);
  await page.eval(`${STEPS}.querySelector(".cs-runline").click()`);
  await page.waitFor(`!${STEPS}.querySelector(".cs-sub")`, "closed again");
  await step(...STEPS_TODAY[6]);
  assert.equal(await page.eval(`!!${STEPS}.querySelector(".cs-sub")`), false, "and it stays closed");
  // two pictures looked at, saved by Hermes as it does before a step says it's done
  const db = new DatabaseSync(stateDb);
  db.exec("pragma busy_timeout = 5000"); // (the OS reads it meanwhile)
  try {
    const now = Date.now() / 1000, add = db.prepare("insert into messages (session_id, role, content, tool_calls, tool_call_id, tool_name, timestamp) values ('live-open', ?, ?, ?, ?, ?, ?)");
    add.run("user", "Check the app on my phone", null, null, null, now - 5);
    STEPS_TODAY.forEach(([name, args], k) => { add.run("assistant", "", JSON.stringify([call(`o${k}`, name, args)]), null, null, now - 4); add.run("tool", "ok", null, `o${k}`, name, now - 4); });
    ["bed.png", "leaf.png"].forEach((n, k) => { add.run("assistant", "", JSON.stringify([call(`p${k}`, "vision_analyze", { image_url: join(work, n), question: "What's here?" })]), null, null, now); });
    for (const n of ["bed.png", "leaf.png"]) sse(res, "tool.started", { tool_name: "vision_analyze", preview: "", args: { image_url: join(work, n), question: "What's here?" } });
    await pause(200);
    ["p0", "p1"].forEach((id) => add.run("tool", looked, null, id, "vision_analyze", Date.now() / 1000 + 1));
  } finally { db.close(); }
  for (let k = 0; k < 2; k++) sse(res, "tool.completed", { tool_name: "vision_analyze", preview: "ok" });
  await page.waitFor(loaded(".chat-steps .cs-run .cs-strip img", 2), "both pictures under the line", 15_000);
  const two = await page.eval<any>(`(() => { const [a, b] = [...${STEPS}.querySelectorAll(".cs-strip a.cs-shot")].map((x) => x.getBoundingClientRect()); return { row: Math.abs(a.top - b.top) < 1, w: Math.round(a.width), same: Math.abs(a.width - b.width) < 1, side: document.documentElement.scrollWidth - innerWidth }; })()`);
  assert.ok(two.row && two.same && two.w > 120 && two.side <= 0, `side by side, big enough to read: ${JSON.stringify(two)}`);
  await shot(page, "phone-390-dark-9-live-pictures");
  sse(res, "run.completed", {});
  res.end();
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a long run folded to its line shows that run's pictures under the line; opened, under each step", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(SIZES[0], "shelf-run");
  await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
  await page.waitFor(`${STEPS}.querySelector(".cs-runline")`, "the run's line");
  await page.waitFor(loaded(".chat-steps .cs-run .cs-strip img", 3), "the run's strip", 15_000);
  const r = await page.eval<any>(`(() => { const run = ${STEPS}.querySelector(".cs-run"); return { line: run.querySelector(".cs-runline .cs-title").textContent,
    kids: [...run.querySelector(".cs-strip").children].map((c) => c.tagName === "A" ? "pic" : c.textContent) }; })()`);
  assert.deepEqual(r, { line: "Looked at 5 images", kids: ["pic", "pic", "pic", "+2"] });
  const gap = await page.eval<any>(`(() => { const run = ${STEPS}.querySelector(".cs-run"), strip = run.querySelector(".cs-strip"), line = run.querySelector(".cs-runline"); return {
    above: Math.round(strip.getBoundingClientRect().top - line.querySelector(".cs-title").getBoundingClientRect().bottom), left: Math.round(strip.getBoundingClientRect().left - line.querySelector(".cs-title").getBoundingClientRect().left) }; })()`);
  assert.ok(gap.above >= 4 && gap.above <= 8 && Math.abs(gap.left) <= 1, `about 6 under the run's line, at its words' left edge: ${JSON.stringify(gap)}`);
  await toSteps(page);
  await shot(page, "desktop-1280-dark-5-run-folded");
  await page.eval(`${STEPS}.querySelector(".cs-run .cs-strip-more").focus()`);
  await page.press("Enter");
  await page.waitFor(`${STEPS}.querySelectorAll(".cs-sub .cs-step").length === 5`, "the run's steps");
  assert.equal(await page.eval(`document.activeElement === ${STEPS}.querySelector(".cs-runline")`), true, "focus on the run's line");
  await page.waitFor(loaded(".chat-steps .cs-sub .cs-shots img", 5), "each step's picture", 15_000);
  assert.equal(await page.eval(`!!${STEPS}.querySelector(".cs-run > .cs-strip")`), false, "opened, the run's row goes");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone 390: a run whose line wraps to two lines keeps its pictures clear of the line's tap area, at its words' left edge", { skip: SKIP, timeout: 120_000 }, async () => {
  for (const size of [SIZES[2], SIZES[3]]) {
    const page = await open(size, "mixed-run");
    await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
    await page.waitFor(loaded(".chat-steps .cs-run .cs-strip img", 3), "the run's strip", 15_000);
    const r = await page.eval<any>(`(() => { const run = ${STEPS}.querySelector(".cs-run"), line = run.querySelector(".cs-runline"), title = line.querySelector(".cs-title"), strip = run.querySelector(".cs-strip"); const lb = line.getBoundingClientRect(), tb = title.getBoundingClientRect(); return {
      lines: Math.round(tb.height / parseFloat(getComputedStyle(title).lineHeight)), lineBottom: lb.bottom,
      tiles: [...strip.children].map((c) => { const b = c.getBoundingClientRect(); return { top: b.top, left: b.left }; }), words: tb.left,
      dir: getComputedStyle(strip).marginInlineStart, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
    assert.equal(r.lines, 2, `the run's line wraps: ${JSON.stringify(r)}`);
    assert.ok(r.tiles.every((t: any) => t.top >= r.lineBottom - 0.5), `no tile over the line's tap area: ${JSON.stringify(r)}`);
    assert.ok(Math.abs(r.tiles[0].left - r.words) <= 1, `at the words' left edge: ${JSON.stringify(r)}`);
    assert.ok(r.overflow <= 0);
    await toSteps(page, `${STEPS}.querySelector(".cs-run")`, 40);
    await shot(page, `${size.name}-8-wrapped-run`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("a picture it looked at and then made again in the same place reads as made; a small one isn't blown up; a long web address ends in an ellipsis on a phone", { skip: SKIP, timeout: 120_000 }, async () => {
  for (const size of [SIZES[0], SIZES[2], SIZES[3]]) {
    const page = await open(size, "redo-sign");
    await page.waitFor(loaded(".chat-steps .cs-strip img", 2), "the strip", 15_000);
    assert.deepEqual(await page.eval(`[...${STEPS}.querySelectorAll(".cs-strip a.cs-shot")].map((a) => a.getAttribute("aria-label"))`), ["Image it made", "Image it looked at"],
      "the redone sign once, as made, first");
    // (its four steps are one run, folded to its line: opened too)
    await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
    await page.waitFor(`${STEPS}.querySelector(".cs-runline")`, "the run's line");
    await page.eval(`${STEPS}.querySelector(".cs-runline").click()`);
    await page.waitFor(loaded(".chat-steps .cs-shots img", 3), "each step's picture", 15_000);
    const tiny = await page.eval<any>(`(() => { const a = [...${STEPS}.querySelectorAll(".cs-shots a.cs-shot")].at(-1), b = a.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; })()`);
    assert.deepEqual(tiny, { w: 120, h: 80 }, "the small picture at its own size");
    const web = await page.eval<any>(`(() => { const row = ${STEPS}.querySelector(".cs-weblink"), a = row.querySelector("a"), cs = getComputedStyle(a); return {
      display: cs.display, ellipsis: cs.textOverflow, cut: a.scrollWidth > a.clientWidth, inside: a.getBoundingClientRect().right <= row.getBoundingClientRect().right + 0.5, h: Math.round(row.getBoundingClientRect().height) }; })()`);
    assert.equal(web.ellipsis, "ellipsis");
    assert.ok(web.cut && web.inside, `a long address is cut with an ellipsis inside its row: ${JSON.stringify(web)}`);
    if (size.phone) assert.equal(web.display, "block");
    // the row in the shot, clear of the message box
    await page.eval(`(() => { const sc = document.querySelector(".studio-grid"), el = ${STEPS}.querySelector(".cs-weblink"), box = document.querySelector(".composer-bar").getBoundingClientRect(); sc.scrollTop += el.getBoundingClientRect().bottom - box.top + 120; })()`);
    const clear = await page.eval<any>(`(() => { const r = ${STEPS}.querySelector(".cs-weblink").getBoundingClientRect(), box = document.querySelector(".composer-bar").getBoundingClientRect(); return r.bottom <= box.top && r.top >= 0; })()`);
    assert.equal(clear, true, "the web line is on screen, above the message box");
    await shot(page, `${size.name}-4-web-link`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

// what's near, said this many ms after the browser worked it out, as a busy machine does (what's waiting can be read)
const LATE = (ms: number) => `(() => { const Real = window.IntersectionObserver;
  window.IntersectionObserver = class {
    constructor(cb, o) { this.q = []; this.r = new Real((l) => { this.q.push(...l); setTimeout(() => { const x = this.takeRecords(); if (x.length) cb(x, this); }, ${ms}); }, o); }
    observe(e) { this.r.observe(e); } unobserve(e) { this.r.unobserve(e); } disconnect() { this.r.disconnect(); }
    takeRecords() { return [...this.q.splice(0), ...this.r.takeRecords()]; }
  }; })();`;
for (const late of [0, 40, 80]) test(`only the pictures near the screen are fetched; scrolled away and back, a picture is drawn again${late ? ` (what's near said ${late} ms late)` : ""}`, { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(SIZES[0], "many-pictures", late ? LATE(late) : undefined);
  await page.eval(`${STEPS}.querySelector(".cs-head").click()`);
  await page.waitFor(`${STEPS}.querySelector(".cs-run .cs-strip-more")`, "the run's +N");
  await page.eval(`${STEPS}.querySelector(".cs-run .cs-strip-more").click()`);
  await page.waitFor(`${STEPS}.querySelectorAll(".cs-sub .cs-step").length === 12`, "the twelve steps");
  const last = `(() => { const i = [...${STEPS}.querySelectorAll(".cs-sub .cs-step")][11].querySelector(".cs-shots img"); return i && i.complete && i.naturalWidth > 0; })()`;
  // the steps open with the chat at its end, and it stays there while the pictures take their room: the last ones are
  // near first. Only once the last is drawn (so the page has stopped moving) is the first one scrolled to. Before
  // 2026-12-10 this scrolled straight away, and whether the first picture ever came near went by the machine's speed.
  await page.waitFor(last, "the last picture, where the chat opens", 15_000);
  await toSteps(page, `${STEPS}.querySelector(".cs-sub .cs-step")`, 20);
  await page.waitFor(loaded(".chat-steps .cs-sub .cs-step:first-child .cs-shots img", 1), "the first picture", 15_000);
  await new Promise((r) => setTimeout(r, 800));
  const bytes = () => page.eval<string[]>(`[...new Set(performance.getEntriesByType("resource").map((e) => e.name).filter((n) => n.includes("/step-picture?") && !n.includes("check=1")).map((n) => decodeURIComponent(n.split("path=")[1])))]`);
  // (the ones in the middle were never near: every one is a small box until it says its size, so all twelve were near
  // for a moment, and none of the middle ones' bytes may have followed)
  const early = await bytes();
  assert.ok(early.length < 12 && early.some((n) => n.endsWith("many-0.png")) && early.some((n) => n.endsWith("many-11.png")) && !early.some((n) => /many-(5|6)\.png$/.test(n)), `only those near the screen: ${early.map((n) => n.split("/").at(-1))}`);
  await toSteps(page, `[...${STEPS}.querySelectorAll(".cs-sub .cs-step")][11]`, 20);
  await page.waitFor(last, "the last picture, scrolled to", 15_000);
  await toSteps(page, `${STEPS}.querySelector(".cs-sub .cs-step")`, 20);
  await page.waitFor(`(() => { const i = ${STEPS}.querySelector(".cs-sub .cs-step .cs-shots img"); return i && i.complete && i.naturalWidth > 0; })()`, "the first picture again", 15_000);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a late answer that takes away a focused \"+N\" puts the keyboard's place back on the reply's line", { skip: SKIP, timeout: 120_000 }, async () => {
  // the check of the picture behind "+1" answers two seconds late
  const slow = `(() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes("late.png") && String(u).includes("check=1") ? new Promise((r) => setTimeout(r, 2500)).then(() => f(u, o)) : f(u, o); })();`;
  const page = await open(SIZES[0], "late-hidden", slow);
  await toSteps(page);
  await page.waitFor(`${STEPS}.querySelector(".cs-strip-more")`, "+1 while the last is still being asked about");
  await page.eval(`${STEPS}.querySelector(".cs-strip-more").focus()`);
  await page.waitFor(`!${STEPS}.querySelector(".cs-strip-more")`, "+1 gone once the answer says it can't be shown", 15_000);
  assert.equal(await page.eval(`document.activeElement === ${STEPS}.querySelector(".cs-head")`), true, "focus on the reply's line, not lost");
  assert.deepEqual(page.errors, []);
  await page.close();
});
