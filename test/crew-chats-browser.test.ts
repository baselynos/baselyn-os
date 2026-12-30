// A phone's Crew list, its marks and its press-and-hold menus, in a real browser (a computer's own Crew page is
// test/crew-desk-browser.test.ts), on a throwaway OS with two made-up agents whose Hermes
// homes are shaped like the real ones (test/fake-hermes-state.ts): a chat waiting for an OK, one working, one with a new
// reply, a pinned one, a done one, a one-shot that answered and a room member's session that answered (agents talking, and
// a room's own: never a new reply). Then the menu on a chat and on an agent, Mark read, a rename that clashes, the Crew
// header's Read all with its count, and on a phone the menu as a sheet over a dimmed page.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, router: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let mira: ReturnType<typeof fakeHermes>, jade: ReturnType<typeof fakeHermes>, asking: AbortController | null = null;
// a slow Hermes: a chat's saved messages are answered this long after they're asked for (and each ask is counted)
let slowMessages = 0, lookups = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(100); }
};
const marks = async () => (await api.get("/os/api/comms/marks")).data as { chats: Record<string, Record<string, any>>; agents: Record<string, any>; tops: Record<string, number> };

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true }); // the crew's portraits, as the real build has them
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const home = join(box.dir, "home", ".hermes");
  mira = fakeHermes(home);
  jade = fakeHermes(join(home, "profiles", "jade"));
  // made-up chats from before: each answered a while ago, so they start read
  const old = (h: typeof mira, sid: string, title: string, source = "api_server", ago = 7000) => {
    h.session(sid, source, title); h.say(sid, "user", "Can you look at this?", now() - ago); h.say(sid, "assistant", "Done, here it is.", now() - ago + 10);
  };
  for (const [i, [sid, title]] of ([["truck", "Truck maintenance"], ["hours", "Holiday hours"], ["copy", "Website copy"], ["quotes", "Supplier quotes"]] as const).entries()) old(mira, sid, title, "api_server", 9000 + i * 100);
  old(mira, "notes", "Meeting notes"); old(mira, "brand", "Brand colors"); old(mira, "night", "Nightly check", "oneshot");
  old(mira, "deploy", "Deploy check", "discord"); old(mira, "logs", "Clean up old logs"); old(mira, "invoice", "Invoice follow-up"); old(mira, "plan", "Kitchen remodel plan", "api_server", 6000);
  old(jade, "permits", "Permit research"); old(jade, "pricing", "Pricing survey");
  // older chats from everywhere else a chat can live, for the icons (under Show more, apart from the pinned one)
  old(mira, "dinner", "Dinner plans", "imessage", 9500); old(mira, "groceries", "Grocery run", "bwapp", 9600);
  old(mira, "vendor", "Vendor email", "email", 9700); old(mira, "review", "Council review", "council", 9800); // (a scheduled job's runs never show in the Crew list)
  old(mira, "repo", "Repo cleanup", "cli", 9900);
  // Mira's session in a room: the room's record says so (its title doesn't), and the room is where it's read
  old(mira, "standup", "Crew standup", "api_server", 8000);
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  const at = new Date().toISOString();
  writeFileSync(join(box.dir, "data", "rooms", "crew-standup.json"), JSON.stringify({ id: "crew-standup", name: "Standup", members: ["default"], lead: null, createdAt: at, updatedAt: at,
    messages: [], sessions: { default: "standup" }, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [] }));
  // one address for both agents, as Hermes serves profiles (/p/<profile>/…)
  router = createServer((req, res) => {
    const url = req.url ?? "", m = /^\/p\/jade(\/.*)$/.exec(url);
    if (m) return jade.handle(req, res, m[1]);
    if (slowMessages && /\/messages/.test(url)) { lookups++; return void setTimeout(() => { try { mira.handle(req, res, url); } catch { res.destroy(); } }, slowMessages); }
    return mira.handle(req, res, url);
  });
  await new Promise<void>((r) => router.listen(0, "127.0.0.1", () => r()));
  // a project folder (a chat is put in it only by the last test)
  mkdirSync(join(box.dir, "projects", "Kitchen"), { recursive: true });
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(router.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }] };
    c.projects = { roots: [{ path: join(box.dir, "projects"), kind: "mine" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home,
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_JADE: "hermes-jade-" + "j".repeat(24) });
  api = client(box);
  const tops = (await marks()).tops; // the first look: everything above is read

  // then things happen
  mira.say("invoice", "assistant", "The reminder went out this morning.");
  mira.say("night", "assistant", "All green."); // a one-shot: agents talking, never a new reply
  mira.say("standup", "assistant", "My update for the room."); // the room's: never a new reply here
  jade.say("permits", "assistant", "Found the three permits you need.");
  mira.say("deploy", "user", "Is the deploy done?"); // working: asked, not answered yet
  await api.post("/os/api/comms/default/sessions/notes/mark", { done: true, upTo: tops.default });
  await api.post("/os/api/comms/default/sessions/brand/mark", { pinned: true });
  await api.post("/os/api/comms/default/sessions/groceries/mark", { pinned: true });
  // waiting for an OK, on a reply the OS carries
  asking = new AbortController();
  void fetch(`${box.base}/os/api/comms/default/sessions/logs/stream`, { method: "POST", signal: asking.signal,
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "delete the old logs" }) }).then((r) => r.text()).catch(() => "");
  await until(() => mira.streams.size, (n) => n === 1);
  mira.send("approval.request", { request_id: "q1", command: "rm -rf logs", description: "Deletes files" });
  await until(marks, (m) => m.chats.default?.logs?.mark === "needs" && m.chats.default?.invoice?.mark === "new" && m.chats.default?.deploy?.mark === "working");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  asking?.abort();
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  mira?.close(); jade?.close();
  router?.closeAllConnections?.(); router?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };
/** The list, whether or not something just closed it (on a phone, opening a chat does). */
async function list(page: Page) {
  if (await page.eval(`[...document.querySelectorAll(".chat-row")].some((r) => r.getClientRects().length)`)) return;
  await page.click(`document.querySelector('.titlebar [title^="Show side panel"]')`, "the side panel button");
  await page.waitFor(`[...document.querySelectorAll(".chat-row")].some((r) => r.getClientRects().length)`, "the list");
}
async function open(size = { width: 700, height: 900 }, look: { mobile?: boolean } = {}) {
  const page = await chrome!.newPage(size, { scale: SHOTS ? 2 : 1, ...look }); // pictures for a hand-over at 2×, as a Mac shows the icons
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await list(page);
  return page;
}
/** Each chat row in the panel: its name, the state word in its right-hand slot, any other word there, what its icon
 *  says (where the chat lives), whether it's bold or put away, and pinned, in order. */
type Row = { title: string; mark: string | null; word: string | null; icon: string | null; tip: string | null; drawn: boolean; unread: boolean; done: boolean; pinned: boolean };
const rows = (page: Page) => page.eval<Row[]>(`[...document.querySelectorAll(".chat-row")].map((r) => { const i = r.querySelector(".chat-src"); return {
  title: r.querySelector(".ellipsis")?.textContent ?? "", mark: r.querySelector(".chat-mark")?.textContent ?? null, word: r.querySelector(".chat-word")?.textContent ?? null,
  icon: i?.getAttribute("aria-label") ?? null, tip: i?.getAttribute("title") ?? null, drawn: !!i?.querySelector("svg, img") && i.offsetWidth === 14,
  unread: r.classList.contains("unread"), done: r.classList.contains("done"), pinned: !!r.querySelector(".chat-pin") }; })`);
/** Where a row's status word and icon sit, and whether the row stayed on one line. */
const layout = (page: Page, title: string) => page.eval<{ markRight: number; iconLeft: number; iconRight: number; rowRight: number; markMid: number; iconMid: number; oneLine: boolean; titleCut: boolean }>(`(() => {
  const r = ${row(title)}, m = r.querySelector(".chat-mark, .chat-word")?.getBoundingClientRect(), i = r.querySelector(".chat-src").getBoundingClientRect(), b = r.getBoundingClientRect(), t = r.querySelector(".ellipsis");
  return { markRight: m?.right ?? 0, iconLeft: i.left, iconRight: i.right, rowRight: b.right, markMid: m ? (m.top + m.bottom) / 2 : 0, iconMid: (i.top + i.bottom) / 2,
    oneLine: b.height < 40 && (!m || m.height < 16), titleCut: t.scrollWidth > t.clientWidth };
})()`);
const row = (title: string) => `[...document.querySelectorAll(".chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(title)})`;
const agentRow = (name: string) => `[...document.querySelectorAll("button.row")].find((r) => r.querySelector(".dot") && r.children[1]?.textContent === ${JSON.stringify(name)})`;
/** The words at the right of an agent's row (its counts and status word). */
const counts = (page: Page, name: string) => page.eval<string[]>(`[...(${agentRow(name)}?.querySelectorAll(".count") ?? [])].map((c) => c.textContent)`);
const readAllButton = `[...document.querySelectorAll(".crew-read-all")].find((b) => b.textContent.trim() === "Read all")`;
async function rightClick(page: Page, element: string) {
  await page.eval(`(() => { const el = ${element}; const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height / 2 })); })()`);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the menu");
}
const menu = (page: Page) => page.eval<{ title: string; items: string[] }>(`({ title: document.querySelector(".ctx-menu .ctx-title")?.textContent ?? "",
  items: [...document.querySelectorAll(".ctx-menu .ctx-item")].map((i) => (i.querySelector(".ctx-two > span") ?? i.querySelector(":scope > span:not(.ctx-hint):not(.ctx-tick)")).textContent.trim()) })`);
const pickItem = (page: Page, label: string) => page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i.querySelector(":scope > span:not(.ctx-hint):not(.ctx-tick)")).textContent.trim() === ${JSON.stringify(label)})`, label);
/** Wait for the toast to say exactly this (an earlier one may still be up). */
const toastSays = (page: Page, text: string) => page.waitValue(`document.querySelector(".toast")?.textContent ?? null`, text, `the toast "${text}"`);

test("every chat shows one mark, pinned first and done last, and each agent's count", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  await page.waitFor(`${row("Clean up old logs")}?.querySelector(".chat-mark")`, "the marks");
  // (which agents can chat is asked apart from the marks, and an agent's row says only its status until that's in)
  await page.waitFor(`${agentRow("Mira")}?.querySelector(".chat-needs-count") && ${agentRow("Jade")}?.querySelector(".chat-new-count")`, "each agent's count");
  const first = await rows(page);
  const by = Object.fromEntries(first.map((r) => [r.title, r]));
  assert.equal(first[0].title, "Brand colors", "pinned goes first");
  assert.ok(by["Brand colors"].pinned, "with a pin");
  assert.equal(by["Clean up old logs"].mark, "Needs OK");
  assert.equal(by["Deploy check"].mark, "Working");
  assert.deepEqual([by["Invoice follow-up"].mark, by["Invoice follow-up"].unread], ["New", true]);
  assert.deepEqual([by["Nightly check"]?.mark, by["Nightly check"]?.unread, by["Nightly check"]?.icon], [null, false, "Agent to agent: one-shot"], "a one-shot's answer is agents talking: there, not new");
  assert.deepEqual([by["Crew standup"]?.mark, by["Crew standup"]?.unread], [null, false], "a room's session answered: there, not new");
  assert.deepEqual([by["Kitchen remodel plan"].mark, by["Kitchen remodel plan"].icon], [null, "Started in the OS"], "a chat started in the OS has the OS's mark");
  assert.deepEqual(first.filter((r) => r.word !== null), [], "no source words on the rows any more: the icon says it");
  assert.ok(first.every((r) => r.drawn && r.icon && r.tip === r.icon), "every row has its icon, with the same words on hover");
  // a status word and an icon together on one row: the word, then the icon, side by side on one line
  assert.deepEqual([by["Deploy check"].mark, by["Deploy check"].icon], ["Working", "From Discord"]);
  const dep = await layout(page, "Deploy check");
  assert.ok(dep.markRight <= dep.iconLeft && dep.iconLeft - dep.markRight < 10 && Math.abs(dep.markMid - dep.iconMid) <= 1.5 && dep.oneLine, `side by side: ${JSON.stringify(dep)}`);
  assert.deepEqual([by["Grocery run"]?.pinned, by["Grocery run"]?.icon], [true, "From the phone app"], "pinned, from the phone app");
  assert.equal(by["Meeting notes"], undefined, "done goes under Show more");
  assert.deepEqual(await counts(page, "Mira"), ["1 needs OK"], "needs OK takes the status word's place");
  assert.deepEqual(await counts(page, "Jade"), ["1 new", "Idle"], "new sits beside the status word");
  assert.ok(await page.eval(`!!${readAllButton}`), "Read all is offered while something is unread");
  // the icons line up down the list, whether or not a row has a word beside its icon
  const lefts = await page.eval<number[]>(`[...document.querySelectorAll(".chat-row .chat-src")].map((x) => Math.round(x.getBoundingClientRect().left))`);
  assert.equal(new Set(lefts).size, 1, `one column of icons: ${lefts}`);
  await page.click(`[...document.querySelectorAll(".row.sub.more")].find((b) => /Show \\d+ more/.test(b.textContent))`, "Show more");
  const all = await rows(page);
  assert.deepEqual([all.at(-1)!.title, all.at(-1)!.mark], ["Meeting notes", "Done"], "done sorts last, and says so");
  assert.ok(all.at(-1)!.done);
  assert.equal(await page.eval(`getComputedStyle(${row("Meeting notes")}).opacity`), "1", "put away, not faded out");
  // each kind of place a chat lives, in plain words
  const icon = Object.fromEntries(all.map((r) => [r.title, r.icon]));
  assert.deepEqual([icon["Dinner plans"], icon["Grocery run"], icon["Vendor email"], icon["Council review"], icon["Repo cleanup"], icon["Deploy check"], icon["Nightly check"], icon["Meeting notes"]],
    ["From iMessage", "From the phone app", "From email", "Agent to agent: the council", "From the terminal", "From Discord", "Agent to agent: one-shot", "Started in the OS"]);
  const kinds = await page.eval<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll(".chat-row")].map((r) => [r.querySelector(".ellipsis").textContent, r.querySelector(".chat-src").dataset.sourceKind]))`);
  assert.deepEqual([kinds["Dinner plans"], kinds["Deploy check"], kinds["Grocery run"], kinds["Nightly check"], kinds["Council review"], kinds["Kitchen remodel plan"]], ["apple", "discord", "app", "agent", "agent", "os"]);
  assert.ok(all.every((r) => r.drawn), "every icon drawn at its 14 px");
  // the icons are quieter than the status words; the OS's own mark, on most rows, sits further back than a chat from somewhere else
  const strength = (title: string) => page.eval<number>(`Number(getComputedStyle(${row(title)}.querySelector(".chat-src")).opacity)`);
  const [os, mail, discord, done] = [await strength("Kitchen remodel plan"), await strength("Vendor email"), await strength("Deploy check"), await strength("Meeting notes")];
  assert.ok(os < discord && discord < mail && mail < 1, `the OS's mark sits back, a filled brand mark is eased, none is full strength (${os}, ${discord}, ${mail})`);
  assert.equal(done, os, "a done chat started here keeps the OS mark's quiet strength (its row is already dimmed)");
  assert.equal(await page.eval(`document.body.innerText.includes("api_server") || document.body.innerText.includes("bwapp")`), false, "no raw source ids on screen");
  // the status word says why
  assert.match(await page.eval<string>(`${agentRow("Mira")}.querySelector(".count")?.title ?? ""`), /Mira/);
  await shot(page, "list-dark");
  await page.eval(`document.documentElement.dataset.theme = "light"`);
  // the throwaway OS's own banners (its Codex and Claude aren't signed in) aren't part of this picture
  await page.eval(`document.head.insertAdjacentHTML("beforeend", "<style>.nb-banners { display: none !important; }</style>")`);
  await sleep(200);
  await shot(page, "list-light");
  await page.eval(`document.documentElement.dataset.theme = "dark"`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the right-click menu on a chat: Mark read, Rename with a title that's taken, no Delete", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  await page.waitFor(`${row("Invoice follow-up")}?.classList.contains("unread")`, "the new reply");
  await page.waitFor(`document.querySelector(".ch-row")`, "the channels in the side panel (File in channel… lists them)");
  await rightClick(page, row("Invoice follow-up"));
  const m = await menu(page);
  assert.equal(m.title, "Invoice follow-up");
  assert.deepEqual(m.items, ["Open", "New chat with Mira", "Pin to top", "Mark read", "Mark done", "Rename…", "Move to project…", "File in channel…", "Copy as Markdown", "Copy title"]);
  await shot(page, "menu-dark");
  await pickItem(page, "Mark read");
  await page.waitFor(`!${row("Invoice follow-up")}.classList.contains("unread")`, "read on screen");
  await until(marks, (x) => !x.chats.default?.invoice?.mark);
  // a person's chat can be unread again; a one-shot can't
  await rightClick(page, row("Invoice follow-up"));
  assert.ok((await menu(page)).items.includes("Mark unread"));
  await page.click(`document.querySelector(".ctx-menu .ctx-item")`, "Open"); // closes it, opens the chat
  await list(page);
  await page.click(`[...document.querySelectorAll(".row.sub.more")].find((b) => /Show \\d+ more/.test(b.textContent))`, "Show more").catch(() => {});
  await rightClick(page, row("Nightly check"));
  const one = (await menu(page)).items;
  assert.ok(!one.includes("Mark unread") && !one.includes("Mark read"), `a one-shot has no read marks: ${one}`);
  assert.ok(!one.some((x) => /Delete|Archive|Snooze/.test(x)));
  await page.click(`document.querySelector(".ctx-menu .ctx-item")`, "Open");
  await list(page);
  // rename to a title another chat has: said plainly, nothing changed
  await rightClick(page, row("Kitchen remodel plan"));
  await pickItem(page, "Rename…");
  await page.waitFor(`document.querySelector(".chat-rename")`, "the name box");
  await page.fill(`document.querySelector(".chat-rename")`, "Website copy");
  await page.press("Enter");
  await toastSays(page, "Another chat with Mira already has that name. Pick a different one.");
  assert.ok(await page.eval(`!!${row("Kitchen remodel plan")}`));
  // and a free one goes through
  await rightClick(page, row("Kitchen remodel plan"));
  await pickItem(page, "Rename…");
  await page.waitFor(`document.querySelector(".chat-rename")`, "the name box");
  await page.fill(`document.querySelector(".chat-rename")`, "Kitchen remodel, phase two");
  await page.press("Enter");
  await page.waitFor(`${row("Kitchen remodel, phase two")}`, "the new name in the list");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an agent's menu, and Read all says how many", { skip: SKIP, timeout: 120_000 }, async () => {
  jade.say("pricing", "assistant", "Three quotes came back.");
  await until(marks, (x) => x.agents.jade?.new === 2);
  const page = await open();
  await page.waitFor(`${agentRow("Jade")}?.querySelector(".chat-new-count")`, "Jade's count");
  assert.deepEqual(await counts(page, "Jade"), ["2 new", "Idle"]);
  await rightClick(page, agentRow("Jade"));
  assert.deepEqual((await menu(page)).items, ["Chat with Jade", "New chat", "Mark all read", "Details"]);
  await shot(page, "agent-menu-dark");
  await pickItem(page, "Mark all read");
  await toastSays(page, "Marked 2 chats with Jade read.");
  await page.waitFor(`!${agentRow("Jade")}.querySelector(".chat-new-count")`, "Jade's count gone");
  await rightClick(page, agentRow("Jade"));
  assert.equal(await page.eval(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => i.textContent.startsWith("Mark all read"))?.disabled`), true, "nothing of Jade's is unread");
  await page.press("Escape");
  // a Working chat with an unread reply: Read all reads it too
  mira.say("deploy", "assistant", "Deployed.", now() - 2); mira.say("deploy", "user", "And the logs?");
  mira.say("copy", "assistant", "New draft is ready.");
  await until(marks, (x) => x.agents.default?.unread === 2 && x.chats.default?.deploy?.mark === "working");
  await page.waitFor(readAllButton, "the button", 15_000);
  await page.click(readAllButton);
  await toastSays(page, "Marked 2 chats read.");
  await until(marks, (x) => !Object.values(x.agents).some((a: any) => a.unread));
  await page.waitFor(`!${readAllButton}`, "Read all gone with nothing unread");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with an agent's own page open, New chat, a chat and Roster come out from under it", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  try {
    await page.waitFor(row("Brand colors"), "the chats");
    const details = async () => { // the agent's page, opened from its menu; its chats stay listed in the panel
      await rightClick(page, agentRow("Mira"));
      await page.eval(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => i.textContent.includes("Details")).click()`);
      await page.waitFor(`!document.querySelector(".composer-bar")`, "the agent's own page");
    };
    await details();
    await page.eval(`document.querySelector('button.row[title="New chat (/new)"]').click()`);
    await page.waitFor(`document.querySelector(".composer-bar")`, "a new chat to write in");
    await details();
    await page.eval(`${row("Brand colors")}.click()`);
    await page.waitFor(`document.querySelector(".composer-bar") && document.body.innerText.includes("Done, here it is.")`, "the chat that was pressed");
    await details();
    await page.eval(`[...document.querySelectorAll("button.row")].find((r) => r.textContent.trim() === "Roster").click()`);
    await page.waitFor(`[...document.querySelectorAll("button.row.selected")].some((r) => r.textContent.trim() === "Roster") && !document.querySelector(".composer-bar") && document.querySelector("h1")?.textContent !== "Mira"`, "the roster");
  } finally { await page.close(); }
});

test("on a phone: the same marks in the side panel", { skip: SKIP, timeout: 120_000 }, async () => {
  mira.say("hours", "assistant", "Hours are posted.");
  await until(marks, (x) => x.chats.default?.hours?.mark === "new");
  const page = await open({ width: 390, height: 844 }, { mobile: true });
  await page.waitFor(`${row("Holiday hours")}?.classList.contains("unread")`, "the new reply on a phone");
  assert.equal(await page.eval(`document.documentElement.scrollWidth <= innerWidth`), true, "no sideways scroll");
  // at 390 the title gives way first: the status word and the icon stay whole, inside the row, on one line
  for (const t of await page.eval<string[]>(`[...document.querySelectorAll(".chat-row")].filter((r) => r.offsetWidth).map((r) => r.querySelector(".ellipsis").textContent)`)) {
    const l = await layout(page, t);
    assert.ok(l.oneLine && l.iconRight <= l.rowRight + 0.5 && (!l.markRight || l.markRight <= l.iconLeft), `${t}: ${JSON.stringify(l)}`);
  }
  const wide = await page.eval<number>(`${row("Holiday hours")}.getBoundingClientRect().width`);
  assert.ok(wide <= 390, `the row fits: ${wide}`);
  await shot(page, "phone-dark-list");
  await rightClick(page, row("Holiday hours"));
  assert.equal(await page.eval(`getComputedStyle(document.querySelector(".ctx-scrim")).display`), "block", "the page behind the sheet dims");
  await shot(page, "phone-dark-menu");
  // a tap on the dimmed page closes the sheet and presses nothing under it
  await page.click(`document.querySelector(".ctx-scrim")`, "the dimmed page");
  await page.waitFor(`!document.querySelector(".ctx-menu")`, "the sheet closed");
  assert.ok(await page.eval(`!!${row("Holiday hours")}?.offsetWidth`), "the side panel is still there");
  await until(marks, (x) => x.chats.default?.hours?.mark === "new");
  // opening the chat reads it: up to what it drew, once it has
  await page.click(row("Holiday hours"), "the chat");
  await until(marks, (x) => !x.chats.default?.hours?.mark);
  await page.eval(`document.documentElement.dataset.theme = "light"`);
  await page.eval(`document.head.insertAdjacentHTML("beforeend", "<style>.nb-banners { display: none !important; }</style>")`);
  if (!(await page.eval(`!!${row("Holiday hours")}?.offsetWidth`))) await page.click(`document.querySelector("[title*='side panel']")`, "the side panel button");
  await page.waitFor(`${row("Holiday hours")}?.offsetWidth`, "the list again");
  if (!Object.values((await marks()).agents).some((a: any) => a.unread)) await page.waitFor(`!${readAllButton}`, "the list caught up");
  await sleep(200);
  await shot(page, "phone-light-list");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a reply streamed here is read only once it's drawn, and only while the tab is in front", { skip: SKIP, timeout: 120_000 }, async () => {
  // the chat waiting for an OK finishes (Hermes ends its run): the replies below go to this page's stream alone
  mira.send("run.completed", {}, true);
  asking?.abort();
  await until(() => mira.streams.size, (n) => n === 0);
  const seenOf = () => JSON.parse(readFileSync(join(box.dir, "data", "chat-filing.json"), "utf8"))["h:default:truck"]?.seen ?? 0;
  const page = await chrome!.newPage({ width: 1440, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?crew=chat&profile=default&session=truck`);
  await page.waitFor(`document.querySelector(".composer textarea")`, "the chat box", 20_000);
  await until(seenOf, (n) => n >= 2, 10_000); // opening it told what it drew
  const shown = (text: string) => page.eval<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`);
  const hide = (hidden: boolean) => page.eval(`(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${JSON.stringify(hidden ? "hidden" : "visible")} });
    document.dispatchEvent(new Event("visibilitychange")); })()`);
  /** The owner asks; Hermes streams the answer, saves it, and ends the run. Then the page's lookup of the saved ids is slow. */
  const turn = async (ask: string, answer: string, slow: number) => {
    await page.fill(`document.querySelector(".composer textarea")`, ask, "the message box");
    await page.press("Enter");
    await until(() => mira.streams.size, (n) => n === 1);
    mira.send("assistant.delta", { delta: answer });
    mira.send("assistant.completed", { content: answer });
    mira.say("truck", "user", ask); mira.say("truck", "assistant", answer);
    slowMessages = slow; lookups = 0;
    mira.send("run.completed", {}, true);
    await page.waitFor(`document.body.innerText.includes(${JSON.stringify(answer)})`, "the streamed answer");
    await sleep(1300); // the page has asked Hermes for the answer's id (a second after the reply ended), in front
    assert.ok(lookups > 0, "the page is asking Hermes for its id");
  };

  // (a) the tab goes to the back while the lookup is out: nothing is read until it's in front again
  const before = seenOf();
  await turn("When is the truck due?", "The truck is due on the 9th.", 2500);
  const answer = mira.top();
  await hide(true);
  await sleep(4500); // the lookup came back and was drawn, behind
  assert.equal(seenOf(), before, "nothing read while the tab is behind");
  slowMessages = 0;
  await hide(false);
  await until(seenOf, (n) => n >= answer, 10_000);
  assert.equal(await shown("The truck is due on the 9th."), true);

  // (b) another answer is saved while the lookup is out: it's read only once it's on the screen
  await turn("And the tires?", "Tires are fine.", 1200); // (a page's newer read of the chat replaces a slower one still out)
  mira.say("truck", "assistant", "One more thing: the inspection is next month.");
  const second = mira.top();
  const at = await until(seenOf, (n) => n >= second, 15_000);
  assert.equal(at, second);
  assert.equal(await shown("the inspection is next month"), true, "the answer it read was on the screen when it did");
  slowMessages = 0;
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Notifications off: the owner's page keeps the channel for Crew; demo mode, or Crew off too, opens none", { skip: SKIP, timeout: 120_000 }, async () => {
  const streams = async (path: string) => {
    const page = await chrome!.newPage({ width: 1280, height: 800 });
    await page.init(`window.__es = []; { const E = window.EventSource; window.EventSource = class extends E { constructor(u, o) { super(u, o); window.__es.push(String(u)); } }; }`);
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.goto(`${box.base}${path}`);
    await page.waitFor(`document.querySelector(".activity, .act-btn, .composer-bar")`, "the page", 20_000);
    await sleep(1500);
    const opened = await page.eval<string[]>(`window.__es.filter((u) => u.includes("/os/api/notify/stream"))`);
    await page.eval(`localStorage.clear()`); // demo mode is remembered in this browser: the next page starts plain
    await page.close();
    return opened;
  };
  assert.equal((await api.put("/os/api/features", { notifications: false })).status, 200);
  try {
    const own = await streams("/?crew=chat&profile=default");
    assert.equal(own.length > 0 && own.every((u) => !u.includes("presence=1")), true, `the owner's page has it for Crew: ${own}`);
    assert.deepEqual(await streams("/?demo"), [], "demo mode: none (its presence anchor is Notifications', as before)");
    assert.equal((await api.put("/os/api/features", { crew: false })).status, 200);
    assert.deepEqual(await streams("/"), [], "both off: none");
  } finally { await api.put("/os/api/features", { notifications: true, crew: true }); }
});

test("a chat in a project, renamed in either list, shows its new name in both at once", { skip: SKIP, timeout: 120_000 }, async () => {
  assert.equal((await api.put("/os/api/comms/default/sessions/quotes/project", { project: "kitchen" })).status, 200);
  const page = await open();
  const named = (title: string) => page.eval<number>(`[...document.querySelectorAll(".chat-row")].filter((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(title)}).length`);
  const inProject = `[...document.querySelectorAll(".chat-row")].find((r) => (r.title ?? "").startsWith("Kitchen"))`;
  await page.waitFor(`${inProject}`, "the project's chat");
  // the project's list: which agent, in words, and the OS's mark (a project chat is always one started in the OS)
  assert.deepEqual(await page.eval(`[${inProject}.querySelector(".chat-word")?.textContent, ${inProject}.querySelector(".chat-src")?.getAttribute("aria-label")]`), ["Mira", "Started in the OS"]);
  await page.waitFor(`document.querySelector(".chat-row.sub")`, "the agent's own list");
  if (!(await page.eval(`!!${row("Supplier quotes")}`))) await page.click(`[...document.querySelectorAll(".row.sub.more")].find((b) => /Show \\d+ more/.test(b.textContent))`, "Show more");
  await page.waitFor(`${row("Supplier quotes")}`, "the chat in Mira's list");
  const rename = async (el: string, to: string) => {
    await rightClick(page, el);
    await pickItem(page, "Rename…");
    await page.waitFor(`document.querySelector(".chat-rename")`, "the name box");
    await page.fill(`document.querySelector(".chat-rename")`, to);
    await page.press("Enter");
  };
  // renamed in the agent's list: the project's list has the new name too, at once
  await rename(row("Supplier quotes"), "Supplier quotes, round two");
  await until(() => named("Supplier quotes, round two"), (n) => n === 2, 4000);
  // and renamed in the project's list: the agent's list has it too
  await rename(inProject, "Supplier quotes, final");
  await until(() => named("Supplier quotes, final"), (n) => n === 2, 4000);
  assert.equal(await named("Supplier quotes, round two"), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("demo mode: the sample chats show their icons, and nothing real", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage({ width: 700, height: 900 }, { scale: SHOTS ? 2 : 1 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?demo&crew=chat&profile=default`);
  await page.waitFor(`document.querySelector(".composer-bar")`, "the chat box", 20_000);
  await list(page);
  await page.waitFor(`new Set([...document.querySelectorAll(".chat-row .chat-src")].map((i) => i.dataset.sourceKind)).size >= 3`, "the sample chats", 20_000);
  await shot(page, "demo-dark-list");
  const seen = await rows(page);
  assert.ok(seen.every((r) => r.drawn && r.icon), "each sample chat has its icon");
  assert.ok(new Set(seen.map((r) => r.icon)).size >= 3, `a mix of places: ${seen.map((r) => r.icon)}`);
  assert.equal(seen.some((r) => /Truck|Invoice|Kitchen|Deploy/.test(r.title)), false, "no real chat in demo mode");
  await page.eval(`localStorage.clear()`); // demo mode is remembered in this browser: the next page starts plain
  assert.deepEqual(page.errors, []);
  await page.close();
});
