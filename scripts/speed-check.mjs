// How fast the OS opens and moves between screens, measured the same way every time: a throwaway OS with made-up chats
// and projects (its project folder answers as slowly as a network share), headless Chrome, and three made-up links
// between them. A little proxy in front gzips as Caddy does in front of the real one. About a minute.
//   node scripts/speed-check.mjs                       this checkout, built now
//   node scripts/speed-check.mjs --dist <folder>       a UI that's built already
//   node scripts/speed-check.mjs --repo <checkout>     another checkout (its server, and its UI unless --dist says so)
//   node scripts/speed-check.mjs --json <file>         the numbers, kept
//   node scripts/speed-check.mjs --compare <before.json> <after.json>
// It never looks at a real OS or its data.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createGzip } from "node:zlib";

const HERE = resolve(import.meta.dirname, "..");
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : ""; };
const LINKS = [ // round trip in ms, megabits a second
  { id: "home", say: "Home (5 ms, 200 Mbps)", ms: 5, mbps: 200 },
  { id: "away", say: "Away (80 ms, 20 Mbps)", ms: 80, mbps: 20 },
  { id: "bad", say: "Bad (200 ms, 5 Mbps)", ms: 200, mbps: 5 },
];
const STEPS = [["kb", "Sent, first open (KB)"], ["picture", "First picture"], ["ready", "First screen with its data"], ["warmPicture", "Opened again: first picture"], ["warmReady", "Opened again: with its data"],
  ["agents", "To Crew"], ["chats", "Open an agent: its chats"], ["chat", "Open a chat"], ["chatAgain", "Back to that chat"], ["projects", "To Projects"], ["command", "Back to Command"], ["calendar", "To Calendar"], ["back", "Back to Crew, that chat on it"]];
const say = (id, v) => (v === undefined || v === null ? "?" : id === "kb" ? `${v}` : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v} ms`);

if (process.argv.includes("--compare")) {
  const at = process.argv.indexOf("--compare"), [a, b] = [1, 2].map((i) => JSON.parse(readFileSync(process.argv[at + i], "utf8")));
  console.log(`| | ${LINKS.map((l) => `${l.say}`).join(" | ")} |\n|---|${LINKS.map(() => "---").join("|")}|`);
  for (const [id, words] of STEPS) console.log(`| ${words} | ${LINKS.map((l) => `${say(id, a[l.id]?.[id])} → **${say(id, b[l.id]?.[id])}**`).join(" | ")} |`);
  process.exit(0);
}

const repo = resolve(arg("repo") || HERE), work = mkdtempSync(join(tmpdir(), "bwos-speed-"));
const { sandbox, start, stop, configure, client, TOKEN, homes } = await import(join(repo, "test/helpers.ts"));
const { findChrome, launch } = await import(join(HERE, "test/cdp.ts"));
const { fakeHermes, now } = await import(join(HERE, "test/fake-hermes-state.ts"));
const found = findChrome();
if (!found.bin) { console.error(found.why); process.exit(1); }
const quiet = (ms) => new Promise((r) => setTimeout(r, ms));

let dist = arg("dist");
if (!dist) {
  dist = join(work, "dist");
  await (await import(join(repo, "node_modules/vite/dist/node/index.js"))).build({ root: repo, configFile: join(repo, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
}
// ── the made-up OS ──
const box = await sandbox(), shared = join(box.dir, "share");
for (let i = 1; i <= 16; i++) {
  const root = join(shared, `Project ${String(i).padStart(2, "0")}`);
  for (const [dir, n] of [["Assets/Pictures", 70], ["Assets/Video", 30], ["Docs", 20]]) { mkdirSync(join(root, dir), { recursive: true }); for (let f = 0; f < n; f++) writeFileSync(join(root, dir, `file ${f}.txt`), "made up"); }
}
const ada = fakeHermes(homes(box).BWOS_HERMES_HOME), LINE = "The plan holds and the next step is small, so we check it twice before it goes out to anybody. ";
for (let c = 0; c < 24; c++) {
  ada.session(`c${c}`, "api_server", `Chat ${c}`);
  ada.db.exec("begin");
  for (let m = 0; m < 60; m++) ada.say(`c${c}`, m % 2 ? "assistant" : "user", `${LINE.repeat(m % 2 ? 6 : 1)}(${c}.${m})`, now() - 90_000 - c * 1000 + m);
  ada.db.exec("commit");
}
configure(box, (c) => { c.features = { ...c.features, calendar: true }; c.projects = { roots: [{ path: shared, kind: "mine" }] }; });
const hermes = await ada.listen();
configure(box, (c) => { c.hermes = { api: hermes, profiles: [{ id: "default", name: "Ada" }] }; });
const os = await start(box, { BWOS_DIST: resolve(dist), HERMES_KEY_DEFAULT: "k".repeat(30), NODE_OPTIONS: `--import ${join(HERE, "test/slow-disk.mjs")}`, SLOW_UNDER: shared, SLOW_MS: "0.3" });
const api = client(box);
const due = await api.post("/os/api/jot", { kind: "remind", text: "Call the tile shop", dueAt: new Date(Date.now() + 2000).toISOString() });
if (due.status >= 300) throw new Error(`the reminder: ${JSON.stringify(due.data)}`);
await quiet(2500); // (late by the time the page opens, so Command shows it)
await api.get("/os/api/comms/marks"); // (everything so far is read)
// ── Caddy's part ──
const proxy = createServer((req, res) => {
  const own = `127.0.0.1:${box.port}`, headers = { ...req.headers, host: own };
  if (headers.origin) headers.origin = `http://${own}`;
  const up = request({ host: "127.0.0.1", port: box.port, path: req.url, method: req.method, headers }, (r) => {
    const zip = !r.headers["content-encoding"] && r.statusCode === 200 && /gzip/.test(String(req.headers["accept-encoding"])) && /^(text\/(?!event-stream)|application\/(json|javascript|manifest))/.test(String(r.headers["content-type"]));
    const headers = { ...r.headers };
    if (zip) { delete headers["content-length"]; headers["content-encoding"] = "gzip"; }
    res.writeHead(r.statusCode, headers);
    if (zip) r.pipe(createGzip({ level: 5 })).pipe(res); else { res.flushHeaders(); r.pipe(res); }
  });
  up.on("error", () => res.destroy()); res.on("close", () => up.destroy());
  req.pipe(up);
});
await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${proxy.address().port}`;

// ── one link, start to end ──
const NAMES = { agents: "Crew", projects: "Projects", command: "Command" };
const AREA = (name) => `[...document.querySelectorAll(".center button")].find((b) => b.textContent.endsWith(${JSON.stringify(name)}))`;
const bar = (view) => `[...document.querySelectorAll(".activity button")].find((b) => [b.getAttribute("aria-label"), b.querySelector(".act-label")?.textContent].includes(${JSON.stringify(NAMES[view])}))`;
const SHOWS = {
  ready: `document.body.textContent.includes("Call the tile shop")`,
  agents: `document.querySelector(".center")?.textContent.includes("Chat with Ada")`,
  projects: `document.querySelector(".center")?.textContent.includes("Project 07")`,
  calendar: `document.querySelector(".native-calendar")?.textContent.includes("Call the tile shop")`,
};
const chatRow = (name) => `[...document.querySelectorAll(".chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(name)})`;
const ADA = `[...document.querySelectorAll(".side button.row")].find((b) => b.textContent.includes("Ada"))`;
/** Milliseconds from the press to the picture that shows it, on the page's own clock. */
const press = async (page, element, shows, what) => {
  if (!(await page.eval(`!!${element}`))) throw new Error(`Nothing to press for ${what}. The page says: ${await page.eval("document.body.innerText.slice(0, 900)")}`);
  await page.hover(element, what);
  await quiet(150); // (a hand takes longer than that from getting to a button to pressing it)
  const ms = await page.eval(`new Promise((done) => { const t = performance.now(), end = t + 15000; (${element}).click();
    const look = () => { if (${shows}) return requestAnimationFrame(() => done(Math.round(performance.now() - t))); if (performance.now() > end) return done(-1); requestAnimationFrame(look); }; look(); })`);
  if (ms < 0) throw new Error(`${what} never showed. The page says: ${await page.eval("document.body.innerText.slice(0, 900)")}\n${page.errors.join("\n")}`);
  return ms;
};
async function run(link, chrome) {
  const out = {};
  const page = await chrome.newPage({ width: 1440, height: 900 });
  let bytes = 0;
  const off = page.hear("Network.dataReceived", (p) => { bytes += p.encodedDataLength; });
  await page.cookie({ name: "bwos", value: TOKEN, url: base });
  await page.clearCache();
  await page.link(link);
  await page.init(`try { if (!sessionStorage.set) { sessionStorage.set = 1; localStorage.removeItem("bwos.layout.v1"); } } catch {}`);
  const opened = async () => {
    await page.waitFor(SHOWS.ready, "the first screen's data", 20_000).catch(async (e) => { throw new Error(`${e.message}\nThe page says: ${await page.eval("document.body.innerText.slice(0, 600)")}\n${page.errors.join("\n")}`); });
    return page.eval(`({ picture: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0), ready: Math.round(performance.now()) })`);
  };
  await page.goto(`${base}/`);
  Object.assign(out, await opened(), { kb: Math.round(bytes / 1000) });
  await quiet(2000); // (somebody reads the first screen)
  const go = async (id, element, shows) => { out[id] = await press(page, element, shows, id); await quiet(500); };
  const chat = (id, n) => go(id, chatRow(`Chat ${n}`), `document.querySelector(".center").textContent.includes("(${n}.59)")`);
  await go("agents", bar("agents"), SHOWS.agents); await quiet(1000); // (who can chat comes a moment after the screen on a slow link)
  await go("chats", ADA, `!!${chatRow("Chat 4")}`);
  await chat("chat", 2); await chat("other", 3); await chat("chatAgain", 2);
  await go("projects", bar("projects"), SHOWS.projects);
  await go("command", bar("command"), SHOWS.ready);
  await go("calendar", AREA("Calendar"), SHOWS.calendar);
  await go("back", bar("agents"), `document.querySelector(".center").textContent.includes("(2.59)")`);
  await page.eval(`localStorage.removeItem("bwos.layout.v1"), sessionStorage.removeItem("set"), 1`);
  await page.goto(`${base}/`);
  const again = await opened();
  out.warmPicture = again.picture; out.warmReady = again.ready;
  if (page.errors.length) out.errors = page.errors;
  off(); await page.close();
  return out;
}
const results = {};
let chrome;
try {
  chrome = await launch(found.bin);
  await run(LINKS[0], chrome); // (the server's and the machine's first time isn't what's measured)
  for (const link of LINKS) { results[link.id] = await run(link, chrome); console.log(link.say, STEPS.map(([id, words]) => `${words}: ${say(id, results[link.id][id])}`).join(" · "), results[link.id].errors ?? ""); }
} finally {
  await chrome?.close().catch(() => {});
  proxy.closeAllConnections(); proxy.close();
  await stop(os).catch(() => {});
  ada.close();
  for (const d of [box.dir, work]) if (existsSync(d)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
if (arg("json")) writeFileSync(arg("json"), JSON.stringify(results, null, 1));
process.exit(0); // (the made-up agent keeps its door open otherwise)
