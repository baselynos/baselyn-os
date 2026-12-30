// Crew on a computer in a real browser (src/views/crew/): the bar of tabs, every agent's chats in one list with what
// waits for the owner first, the faces that narrow it, a new chat, then Saved, Updates and Agents. On a throwaway OS with
// two made-up agents, and on one with a single agent. A phone keeps its own Crew (test/crew-chats-browser.test.ts).
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS, OTTO = "otto-key-" + "o".repeat(30);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; ; await sleep(100)) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); }
};

type Hermes = ReturnType<typeof fakeHermes>;
let dist = "", chrome: Browser | null = null, router: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>, mira: Hermes, jade: Hermes, asking: AbortController | null = null;
/** An agent's post in a channel. */
const say = async (slug: string, body: object, key = AGENT_KEY) => {
  const r = await fetch(`${box.base}/os/api/agent/channels/${slug}/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, await r.text());
  await sleep(4);
};
let solo: { box: Box; srv: ChildProcess; hermes: Hermes; server: Server } | null = null;
const sent: { url: string; body: any }[] = []; // every message that reached Hermes
const marks = async () => (await api.get("/os/api/comms/marks")).data as { chats: Record<string, Record<string, any>> };
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as any).port)));

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  chrome = await launch((found as { bin: string }).bin);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  box = await sandbox();
  const home = join(box.dir, "home", ".hermes");
  mira = fakeHermes(home);
  jade = fakeHermes(join(home, "profiles", "jade"));
  const old = (h: Hermes, sid: string, title: string, source = "api_server", ago = 7000) => {
    h.session(sid, source, title); h.say(sid, "user", "Can you look at this?", now() - ago); h.say(sid, "assistant", `About ${title.toLowerCase()}: done.`, now() - ago + 10);
  };
  old(mira, "invoice", "Invoice follow-up"); old(mira, "deploy", "Deploy check", "discord", 7100); old(mira, "logs", "Clean up old logs", "api_server", 7200);
  old(mira, "plan", "Kitchen plan", "api_server", 7300); old(mira, "notes", "Meeting notes", "api_server", 7400); old(mira, "brand", "Brand colors", "api_server", 7500);
  old(mira, "night", "Nightly check", "oneshot", 7600);
  for (const [id, title, ago] of [["paint", "Paint order", 7800], ["roof", "Roof quote", 7900]] as const) old(mira, id, title, "api_server", ago);
  old(jade, "permits", "Permit research"); old(jade, "pricing", "Pricing survey", "api_server", 7700);
  let made = 0;
  router = createServer((req, res) => {
    const url = req.url ?? "", m = /^\/p\/jade(\/.*)$/.exec(url), h = m ? jade : mira, path = m ? m[1] : url;
    if (req.method === "POST" && /\/chat\/stream$/.test(path)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => { try { sent.push({ url, body: JSON.parse(raw) }); } catch {} }); }
    if (req.method === "POST" && /\/api\/sessions$/.test(path)) {
      const id = `made-${++made}`; h.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    return h.handle(req, res, path);
  });
  const port = await listen(router);
  const shop = join(box.dir, "Ventures", "Harbor Refit");
  mkdirSync(shop, { recursive: true });
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Ventures"), kind: "mine" }] }; c.hermes = { api: `http://127.0.0.1:${port}`, profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, BWOS_PREVIEWS: "off", BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}`,
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_JADE: "hermes-jade-" + "j".repeat(24) });
  api = client(box);
  await marks(); // the first look: everything above is read

  mira.say("invoice", "assistant", "The reminder went out this morning.", now() - 30);
  mira.say("deploy", "user", "Is it out yet?");
  jade.say("permits", "assistant", "Found the three permits you need.");
  await api.post("/os/api/comms/default/sessions/notes/mark", { done: true, upTo: mira.top() });
  await api.post("/os/api/comms/default/sessions/brand/mark", { pinned: true });
  asking = new AbortController();
  void fetch(`${box.base}/os/api/comms/default/sessions/logs/stream`, { method: "POST", signal: asking.signal, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ input: "delete the old logs" }) }).then((r) => r.text()).catch(() => "");
  await until(() => mira.streams.size, (n) => n === 1);
  mira.send("approval.request", { request_id: "q1", command: "rm -rf logs", description: "Deletes files" });
  await until(marks, (m) => m.chats.default?.logs?.mark === "needs" && m.chats.default?.invoice?.mark === "new" && m.chats.jade?.permits?.mark === "new");

  // what the agents posted
  await say("ops", { title: "Backup drive is 91% full", body: "It fills in about nine days.", needsYou: true }, OTTO);
  await say("recaps", { title: "Week so far", body: "Four jobs closed, one waiting on parts." });
});
after(async () => {
  asking?.abort();
  await chrome?.close().catch(() => {});
  for (const s of [srv, solo?.srv]) if (s) await stop(s).catch(() => {});
  for (const h of [mira, jade, solo?.hermes]) { for (const s of h?.streams ?? []) s.destroy(); h?.close(); }
  for (const s of [router, solo?.server]) { s?.closeAllConnections?.(); s?.close(); }
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => { if (SHOTS) { await page.settle(); writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); } };
async function open(link = "?view=agents", o: { size?: { width: number; height: number }; finger?: boolean; base?: string } = {}) {
  const page = await chrome!.newPage(o.size ?? { width: 1440, height: 900 }, { scale: SHOTS ? 2 : 1 });
  if (o.finger) { await page.touchOnly(); await page.smallIpadFit(false); }
  const base = o.base ?? box.base;
  await page.cookie({ name: "bwos", value: TOKEN, url: base });
  await page.goto(`${base}/${link}`);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.waitFor(`document.querySelector(".crew-strip button")`, "Crew's bar", 20_000);
  return page;
}
const tab = (name: string) => `[...document.querySelectorAll(".crew-strip button")].find((b) => b.children[1]?.textContent === ${JSON.stringify(name)})`;
const row = (title: string) => `[...document.querySelectorAll(".crew-list .chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(title)})`;
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)} && b.getClientRects().length)`;
const item = (words: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => i.textContent.includes(${JSON.stringify(words)}))`;
/** The list as it reads: each section's name and its rows. */
const list = (page: Page) => page.eval<Record<string, string[]>>(`Object.fromEntries([...document.querySelectorAll(".crew-list .crew-sec")].map((s) => [s.getAttribute("aria-label"), [...s.querySelectorAll(".chat-row")].map((r) => r.querySelector(".ellipsis").textContent)]))`);
const typed = (page: Page) => page.eval<string>(`document.querySelector(".composer textarea")?.value ?? ""`);
const fits = (page: Page) => page.eval<boolean>(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
const loaded = (page: Page) => page.waitFor(`${row("Invoice follow-up")} && ${row("Permit research")} && ${row("Clean up old logs")} && document.querySelector('.crew-sec[aria-label="Needs You"]')`, "every agent's chats", 20_000);

test("Chats: one list for every agent, what waits for the owner first; a face shows only theirs; the list hides and comes back", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  await loaded(page);
  assert.equal(await page.eval(`[...document.querySelectorAll(".side")].some((x) => x.getClientRects().length)`), false, "no second list beside it");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".crew-strip button")].map((b) => b.children[1].textContent)`), ["Chats", "Schedules", "Saved", "Updates", "Agents"]);
  assert.deepEqual(await list(page), { "Needs You": ["Clean up old logs"], Working: ["Deploy check"], New: ["Permit research", "Invoice follow-up"], Pinned: ["Brand colors"], Earlier: ["Kitchen plan", "Pricing survey", "Paint order", "Roof quote"], Done: [], "Between Agents": [] });
  assert.match(await page.eval<string>(`${row("Permit research")}.textContent`), /Found the three permits you need\./, "with its last words");
  assert.equal(await page.eval(`${tab("Chats")}.querySelector("[aria-label], .sr-only, .count, .chip")?.textContent.trim().startsWith("1")`), true, "and the tab says how many wait");
  assert.equal(await page.eval(`document.querySelector(".crew-need")?.textContent`), "What do you need?");
  await shot(page, "chats");

  // what's done, and what the agents said to each other, are put away and one press off
  await page.click(`[...document.querySelectorAll(".crew-list button")].find((b) => /^Done/.test(b.textContent.trim()) && !b.classList.contains("chat-row"))`, "Done");
  await page.waitFor(row("Meeting notes"), "what's done");

  const face = (name: string) => `[...document.querySelectorAll(".crew-face-pick")].find((b) => b.getAttribute("aria-label").includes(${JSON.stringify(name)}))`;
  assert.match(await page.eval<string>(`${face("Mira")}.getAttribute("aria-label")`), /^Only Mira's chats: 1 chat needs you, 1 new$/);
  await page.click(face("Jade"), "Jade's face");
  await page.waitFor(`!${row("Invoice follow-up")}`, "only Jade's");
  const hers = await list(page);
  assert.deepEqual([hers.New, hers.Earlier, hers["Needs You"]], [["Permit research"], ["Pricing survey"], undefined]);
  assert.equal(await page.eval(`document.querySelector(".crew-to")?.textContent.trim()`), "Jade", "and a new chat goes to her");
  await page.click(face("Jade"), "Jade's face again");
  await loaded(page);

  const cmdB = `window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true })), 1`;
  await page.eval(cmdB);
  await page.waitFor(`!document.querySelector(".crew-list") && document.querySelector('.crew-bar [aria-label="Show chats"]')`, "the list hidden");
  assert.ok(await fits(page));
  await page.click(`document.querySelector('.crew-bar [aria-label="Show chats"]')`, "Show chats");
  await loaded(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a chat opens beside the list and is read once it's drawn; a new chat goes to who it says, only when it's sent", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  await loaded(page);
  await page.click(row("Invoice follow-up"), "the chat");
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("The reminder went out this morning.")`, "its messages");
  assert.equal(await page.eval(`${row("Invoice follow-up")}.classList.contains("selected")`), true);
  await until(marks, (m) => !m.chats.default?.invoice?.mark);
  await page.waitFor(`!${row("Invoice follow-up")}.classList.contains("unread")`, "read in the list too");
  assert.deepEqual((await list(page)).New.includes("Invoice follow-up"), true, "it stays where it was pressed while it's open");
  await page.click(row("Kitchen plan"), "another chat");
  await page.waitFor(`document.querySelector(".crew-pane").textContent.includes("About kitchen plan: done.")`, "its messages");
  await until(() => list(page), (l) => !l.New?.includes("Invoice follow-up") && !!l.Earlier?.includes("Invoice follow-up"));

  await page.click(button("New Chat"), "New Chat");
  await page.waitFor(`document.querySelector(".crew-need")`, "an empty chat");
  await page.click(`document.querySelector(".crew-to")`, "who it goes to");
  await page.click(item("Jade"), "Jade");
  await page.waitFor(`document.querySelector(".crew-to")?.textContent.trim() === "Jade"`, "to Jade");
  await page.fill(`document.querySelector(".composer textarea")`, "Which permit takes longest?", "the message box");
  assert.equal(sent.some((x) => x.url.startsWith("/p/jade")), false, "nothing goes before it's sent");
  await page.press("Enter");
  await until(() => sent.filter((x) => x.url.startsWith("/p/jade")).length, (n) => n === 1);
  assert.match(JSON.stringify(sent.at(-1)!.body), /Which permit takes longest\?/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a project's new chat keeps its project and the words typed when who it goes to changes; Mark All Read there reads only the project's", { skip: SKIP, timeout: 120_000 }, async () => {
  const file = (session: string, project: string | null) => api.put(`/os/api/comms/default/sessions/${session}/project`, { project });
  const mark = async (sid: string) => (await marks()).chats.default?.[sid]?.mark;
  assert.equal((await file("paint", "harbor-refit")).status, 200);
  mira.say("paint", "assistant", "The paint is ordered."); mira.say("roof", "assistant", "The roof quote came in.");
  await until(async () => [await mark("paint"), await mark("roof")], (m) => m.every((x) => x === "new"));
  const page = await open();
  await loaded(page);
  // "New chat" on the project's own page, the OS showing everything
  await page.eval(`[...document.querySelectorAll("button.act-btn")].find((b) => /Projects/.test(b.getAttribute("aria-label") ?? b.title))?.click(), 1`);
  await page.click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("Harbor Refit") && b.getClientRects().length)`, "the project", 20_000);
  await page.click(`[...document.querySelectorAll("[role=tab]")].find((b) => /^Chats/.test(b.textContent.trim()) && b.getClientRects().length)`, "its Chats", 20_000);
  await page.click(button("New chat"), "New chat", 20_000);
  await page.click(item("With Mira"), "With Mira");
  const fresh = `[...document.querySelectorAll(".crew-pane *")].some((x) => x.childElementCount === 0 && x.textContent.trim() === "New chat in Harbor Refit")`;
  await page.waitFor(fresh, "a new chat in the project");
  await page.fill(`document.querySelector(".composer textarea")`, "Order two more gallons", "the message box");
  await page.click(`document.querySelector(".crew-to")`, "who it goes to");
  await page.click(item("Jade"), "Jade");
  await page.waitFor(`document.querySelector(".crew-to")?.textContent.trim() === "Jade"`, "to Jade");
  assert.deepEqual([await typed(page), await page.eval(fresh)], ["Order two more gallons", true], "the words and the project went along");
  // …and by an agent's face in the bar, the same
  await page.click(`document.querySelector('.crew-face-pick[aria-label^="Only Mira"]')`, "Mira's face");
  await page.waitFor(`document.querySelector(".crew-to")?.textContent.trim() === "Mira"`, "to Mira");
  assert.deepEqual([await typed(page), await page.eval(fresh)], ["Order two more gallons", true], "from the face too");
  await page.click(`document.querySelector(".crew-to")`, "who it goes to");
  await page.click(`[...document.querySelectorAll(".ctx-item")].find((b) => b.textContent.startsWith("Several at Once"))`, "Several at Once");
  await page.waitFor(`document.querySelector(".crew-pane h1")?.textContent.trim() === "New Room"`, "a new room");
  // the OS on that project: the list is its chats, and that's all Mark All Read reaches
  await page.eval(`localStorage.setItem("bwos.scope.v1", JSON.stringify({ project: "harbor-refit" })), 1`);
  await page.goto(`${box.base}/?view=agents`);
  await page.waitFor(`${row("Paint order")} && !${row("Roof quote")}`, "only the project's chats", 20_000);
  await page.click(button("Mark All Read"), "Mark All Read");
  await until(() => mark("paint"), (m) => !m);
  await sleep(300);
  assert.equal(await mark("roof"), "new", "a chat that isn't on this list stays new");
  await page.eval(`localStorage.removeItem("bwos.scope.v1"), 1`);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Saved: a link pasted anywhere on the page stays; Make One Like This types it into a chat and sends nothing", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  await page.click(tab("Saved"), "Saved");
  await page.waitFor(`document.querySelector(".sv-page")?.textContent.includes("Nothing Saved Yet")`, "Saved, empty");
  const n = sent.length;
  await page.paste(`document.body`, "https://www.instagram.com/reel/AbCdEf12345/?igsh=xyz", "the page");
  await page.waitFor(`document.querySelectorAll(".sv-item").length === 1`, "the link, saved");
  const ideas = (await api.get("/os/api/content/ideas")).data;
  assert.deepEqual(ideas.map((i: any) => i.url), ["https://www.instagram.com/reel/AbCdEf12345"], "once, without what the app added to it");
  await page.fill(`document.querySelector(".sv-paste input")`, "x.com/someone/status/1234567890", "the box");
  await page.press("Enter");
  await page.waitFor(`document.querySelectorAll(".sv-item").length === 2`, "the second");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('.sv-find [role="tab"]')].map((t) => t.textContent.trim())`), ["All", "Instagram", "X"]);
  await page.fill(`document.querySelector(".sv-paste input")`, "not a link", "the box");
  await page.press("Enter");
  await page.waitFor(`/isn't a link/.test(document.querySelector(".toast")?.textContent ?? "")`, "it says so");
  assert.equal(await page.eval(`document.querySelector(".sv-paste input").value`), "not a link", "and keeps what was typed");
  await page.click(`[...document.querySelectorAll('.sv-find [role="tab"]')].find((t) => t.textContent.trim() === "Instagram")`, "Instagram");
  await page.waitFor(`document.querySelectorAll(".sv-item").length === 1`, "only Instagram");
  await page.click(`document.querySelector(".sv-item")`, "the post");
  await page.click(button("Make One Like This"), "Make One Like This");
  await page.waitFor(`document.querySelector(".composer textarea")?.value.includes("instagram.com/reel/AbCdEf12345")`, "the words, typed in");
  await sleep(500);
  assert.equal(sent.length, n, "nothing sent");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Updates: what waits for the owner first, then by day; opening the page reads them, and Ask About It only types", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open();
  const waits = async () => (await api.get("/os/api/channels")).data.postsNeedYou;
  assert.equal(await waits(), 1);
  await page.waitFor(`/1/.test(${tab("Updates")}.textContent)`, "one, on the tab");
  await page.click(tab("Updates"), "Updates");
  await page.waitFor(`document.querySelectorAll(".up-row").length === 2`, "both posts");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".up-day")].map((s) => [s.querySelector("h2, h3").textContent.trim(), [...s.querySelectorAll(".up-title")].map((t) => t.textContent.trim())])`),
    [["Needs You", ["Backup drive is 91% full"]], ["Today", ["Week so far"]]]);
  await until(waits, (n) => n === 0);
  await page.waitFor(`!/1/.test(${tab("Updates")}.textContent)`, "the tab's count gone");
  assert.equal(await page.eval(`document.querySelector(".up-day h2, .up-day h3").textContent.trim()`), "Needs You", "still there while the page is open");
  await shot(page, "updates");
  const n = sent.length;
  await page.click(`[...document.querySelectorAll(".up-open")].find((b) => b.textContent.includes("Week so far"))`, "the update");
  await page.waitFor(`document.querySelector(".up-row.open .up-body")?.textContent.includes("one waiting on parts")`, "all of it");
  await page.click(button("Ask About It"), "Ask About It");
  await page.waitFor(`document.querySelector(".composer textarea")?.value.includes("Week so far")`, "about it, typed in");
  assert.equal(sent.length, n, "nothing sent");
  // a check that says the same thing again is one row, and every one of them can be read
  await say("ops", { title: "Fans loud", body: "Tower fan at 3,318 RPM" }, OTTO); await say("ops", { title: "Fans loud", body: "Tower fan at 2,862 RPM" }, OTTO);
  await page.click(tab("Updates"), "Updates");
  const fans = `[...document.querySelectorAll(".up-row")].filter((r) => r.textContent.includes("Fans loud"))`;
  await page.waitFor(`${fans}.length === 1 && ${fans}[0].querySelector(".up-again")?.textContent === "2 times today"`, "both on one row", 20_000);
  await page.click(`${fans}[0].querySelector(".up-open")`, "the row");
  await page.waitFor(`${fans}[0].querySelector(".up-body")?.textContent.includes("2,862")`, "the newest");
  await page.click(`${fans}[0].querySelectorAll(".up-times button")[1]`, "the earlier one's time");
  await page.waitFor(`${fans}[0].querySelector(".up-body")?.textContent.includes("3,318")`, "the earlier one");
  // the channels themselves are still there
  await page.click(tab("Updates"), "Updates");
  await page.click(`document.querySelector('.up-page [aria-label="More"]')`, "More");
  await page.click(item("Open Channels"), "Open Channels");
  await page.waitFor(`document.querySelectorAll(".crew-list .ch-row").length === 7`, "every channel");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Agents: who works here and what they last said; a card leads to their chats, and Add Another only types the request", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open("?crew=agents");
  await page.waitFor(`document.querySelectorAll(".ag-card").length === 2 && document.querySelector(".ag-last")?.textContent`, "both agents");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".ag-card .ag-open")].map((b) => b.getAttribute("aria-label"))`), ["Mira's chats", "Jade's chats"]);
  await shot(page, "agents");
  for (const name of ["Skills", "AI Usage"]) {
    await page.click(`[...document.querySelectorAll('.ag-strip [role="tab"]')].find((t) => t.textContent.trim() === ${JSON.stringify(name)})`, name);
    await page.waitFor(`document.querySelector('.ag-strip [aria-selected="true"]')?.textContent.trim() === ${JSON.stringify(name)} && ${tab("Agents")}.getAttribute("aria-pressed") === "true"`, `${name}, under Agents`);
  }
  await page.click(tab("Agents"), "Agents");
  const n = sent.length;
  await page.click(`[...document.querySelectorAll(".ag-kind")].find((b) => b.textContent.includes("Researcher"))`, "Researcher");
  await page.waitFor(`document.querySelector(".composer textarea")?.value.startsWith("Set up a new agent for me.")`, "the request, typed in");
  assert.match(await typed(page), /Name: Researcher\n[\s\S]*add-an-agent[\s\S]*Check with me before anything restarts\./);
  assert.equal(await page.eval(`document.querySelector(".crew-to")?.textContent.trim()`), "Mira", "to the first agent");
  await sleep(500);
  assert.equal(sent.length, n, "nothing sent");
  // "Roster" anywhere (a link, the menu on Crew's button) is this page, not a new chat
  await page.goto(`${box.base}/?crew=roster`);
  await page.waitFor(`document.querySelectorAll(".ag-card").length === 2 && ${tab("Agents")}.getAttribute("aria-pressed") === "true"`, "the agents", 20_000);
  await page.click(`document.querySelector('.ag-open[aria-label="Jade\\'s chats"]')`, "Jade's card");
  await page.waitFor(`${row("Permit research")} && !${row("Kitchen plan")}`, "only Jade's chats");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("one agent: the same page with nobody to pick from", { skip: SKIP, timeout: 120_000 }, async () => {
  const b = await sandbox(), home = join(b.dir, "home", ".hermes"), hermes = fakeHermes(home);
  hermes.session("hello", "api_server", "First chat"); hermes.say("hello", "user", "Hi", now() - 900); hermes.say("hello", "assistant", "Hi. What are we doing today?", now() - 890);
  const server = createServer((req, res) => hermes.handle(req, res, req.url ?? "")), port = await listen(server);
  configure(b, (c) => { c.instance = { product: "Harbor OS", owner: "Kira", brand: "Harbor", short: "OS", pronoun: "she" }; c.hermes = { api: `http://127.0.0.1:${port}`, profiles: [{ id: "default", name: "Ada" }] }; });
  solo = { box: b, hermes, server, srv: await start(b, { BWOS_DIST: dist, HOME: join(b.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, BWOS_PREVIEWS: "off", HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) }) };
  const page = await open("?view=agents", { base: b.base });
  await page.waitFor(row("First chat"), "the chat", 20_000);
  assert.deepEqual(await page.eval(`[document.querySelectorAll(".crew-face-pick").length, document.querySelectorAll(".crew-who").length, document.querySelectorAll(".crew-to").length]`), [0, 0, 0]);
  await shot(page, "one-agent");
  await page.click(tab("Agents"), "Agents");
  await page.waitFor(`document.querySelector(".page-title")?.textContent.trim() === "Your Agent" && document.querySelectorAll(".ag-card").length === 1`, "Your Agent");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("an iPad and a small window: every tab fits, and what a finger presses in the bar and the list is a finger's size; 700 and under is a phone's Crew", { skip: SKIP, timeout: 180_000 }, async () => {
  for (const [width, height] of [[744, 1133], [834, 1210], [1024, 1366]] as const) {
    const page = await open("?crew=chat&profile=default", { size: { width, height }, finger: true }); // (a browser opens Crew where it was left)
    await loaded(page);
    for (const name of ["Chats", "Schedules", "Saved", "Updates", "Agents"]) {
      await page.click(tab(name), name);
      await page.waitFor(`${tab(name)}.getAttribute("aria-pressed") === "true"`, name);
      await page.settle();
      assert.ok(await fits(page), `${name} at ${width}`);
      const small = await page.eval<string[]>(`[...document.querySelectorAll(".crew-bar button, .crew-list button")].filter((b) => b.getClientRects().length && b.getBoundingClientRect().height < 35.5 && getComputedStyle(b).opacity !== "0").map((b) => (b.getAttribute("aria-label") || b.textContent.trim()).slice(0, 40) + " " + b.getBoundingClientRect().height)`);
      assert.deepEqual(small, [], `${name} at ${width}`);
    }
    assert.equal(await page.eval(`(() => { const b = [...document.querySelectorAll(".crew-bar button")].filter((x) => x.getClientRects().length).at(-1).getBoundingClientRect(); return b.right <= innerWidth; })()`), true, `New Chat is on screen at ${width}`);
    assert.equal(await page.eval(`(() => { const s = document.querySelector(".crew-strip"); return s.scrollWidth <= s.clientWidth + 1; })()`), true, `and so is every tab at ${width}`);
    if (width === 744) await shot(page, "ipad-744");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  const phone = await chrome!.newPage({ width: 700, height: 900 });
  await phone.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await phone.goto(`${box.base}/?view=agents`);
  await phone.waitFor(`document.querySelector(".app .activity .act-btn")`, "the OS", 20_000);
  await phone.waitFor(`document.querySelector('.titlebar [title*="side panel"]')`, "a phone's own list button");
  assert.equal(await phone.eval(`!!document.querySelector(".crew-bar")`), false);
  await phone.close();
});
