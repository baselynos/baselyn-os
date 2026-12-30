// Crew → Channels in a real browser (src/views/channels.tsx, server/channels.ts), on a throwaway OS with two made-up
// agents whose Hermes homes are shaped like the real ones (test/fake-hermes-state.ts): the side panel's sections and
// channels with what's new, a channel's posts, links and an agent's reply, writing a note and a message that becomes a
// Crew chat, the owner's menus (new, edit, archive, bring back), filing a chat from the Crew list, what an agent sends
// drawn as text (a reply with nothing in it that fetches), a chat that takes no reply, drafts that stay with their channel,
// no Reply for a chat Hermes' own database can't vouch for right now, where a message goes (a note, a new thread, a reply)
// kept with its channel through a switch, a reload and a send, an answer that comes back late, the live stream dropping
// and coming back, a notice held back for the channel on screen, an iPad both ways up with a finger, a phone, and demo
// mode keeping to its own made-up channels (also when it's switched on while a live answer is still on its way).
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. It keeps pictures (desktop, iPad and
// phone, light and dark; about 9 MB, written over each run) in BWOS_SHOTS, or /tmp/bwos-channels-proof when that isn't
// set; BWOS_SHOTS=off takes none.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
const SHOTS = process.env.BWOS_SHOTS === "off" ? "" : process.env.BWOS_SHOTS || "/tmp/bwos-channels-proof";
const OTTO = "otto-key-" + "o".repeat(30);

let dist = "", chrome: Browser | null = null, router: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let mira: ReturnType<typeof fakeHermes>, jade: ReturnType<typeof fakeHermes>;
const sent: { url: string; body: any }[] = []; // every message the OS sent an agent
let made = 0;
const ids: Record<string, string> = {};        // each channel's id, by its slug
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 600)}`); await sleep(100); }
};
const say = async (slug: string, body: object, key = AGENT_KEY) => {
  const r = await fetch(`${box.base}/os/api/agent/channels/${slug}/messages`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, `${slug}: ${await r.clone().text()}`);
  return r.json();
};
const feed = async (slug: string) => (await api.get(`/os/api/channels/${ids[slug]}`)).data as any;
/** Mira's reply to the message she was last sent: saved in her chat, then the run ends. */
const answers = (h: typeof mira, session: string, asked: string, reply: string) => {
  h.say(session, "user", asked);
  h.say(session, "assistant", reply);
  h.send("assistant.completed", { content: reply });
  h.send("run.completed", {}, true);
};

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
  // a chat from before, answered a while ago: the one that gets filed into a channel
  mira.session("flyer", "api_server", "Flyer follow-up"); mira.say("flyer", "user", "Any word from the print shop?", now() - 7000); mira.say("flyer", "assistant", "They quoted two days.", now() - 6990);
  jade.session("permits", "api_server", "Permit research"); jade.say("permits", "user", "Which permits?", now() - 7000); jade.say("permits", "assistant", "Three of them.", now() - 6990);
  // one address for both agents, as Hermes serves profiles (/p/<profile>/…); every message is written down, and each
  // new chat gets an id of its own
  router = createServer((req, res) => {
    const url = req.url ?? "", m = /^\/p\/jade(\/.*)$/.exec(url), h = m ? jade : mira, path = m ? m[1] : url;
    if (req.method === "POST" && /\/chat\/stream$/.test(path)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => { try { sent.push({ url, body: JSON.parse(raw) }); } catch {} }); }
    if (req.method === "POST" && /\/api\/sessions$/.test(path)) {
      const id = `made-${++made}`;
      h.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    return h.handle(req, res, path);
  });
  await new Promise<void>((r) => router.listen(0, "127.0.0.1", () => r()));
  configure(box, (c) => { c.hermes = { api: `http://127.0.0.1:${(router.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }, { id: "jade", name: "Jade" }] }; });
  srv = await start(box, { BWOS_DIST: dist, HOME: join(box.dir, "home"), HERMES_HOME: home, BWOS_HERMES_HOME: home, BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO}`,
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_JADE: "hermes-jade-" + "j".repeat(24) });
  api = client(box);
  for (const c of (await api.get("/os/api/channels")).data.channels) ids[c.slug] = c.id;
  await api.get("/os/api/comms/marks"); // the first look: every old chat is read

  // what's in the channels when the owner sits down: a talk with Mira, a note, and what the agents posted since
  const first = await api.post(`/os/api/channels/${ids.general}/posts`, { text: "What's left before the open house on Saturday?" });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  await until(() => sent.length, (n) => n === 1);
  answers(mira, "made-1", "What's left before the open house on Saturday?", "Three things:\n\n1. Print the **sign-in sheets**\n2. Confirm the coffee order\n3. Charge the tablet for the slideshow");
  await until(() => feed("general"), (f) => f.posts.at(-1)?.answer?.state === "done");
  await api.post(`/os/api/channels/${ids.inbox}/posts`, { text: "Idea: a two-minute tour of the workshop for the front page." });
  await sleep(20);
  await say("recaps", { title: "Morning brief", body: "**Overnight**\n\n- Backups finished at 2:10 AM\n- Two new enquiries came in through the site\n\nNothing needs you before 10.", links: ["https://reports.example/brief/today", { label: "Enquiries", url: "https://site.example/enquiries?since=yesterday" }] });
  await say("recaps", { title: "Week so far", body: "Four jobs closed, one waiting on parts." });
  await say("research", { title: "What the page had", body: "The pricing table is built like this:\n\n```html\n<table class=\"prices\"><img src=x onerror=\"window.__pwned = 1\"></table>\n```\n\nand the note says `<b>` is allowed, where 5 < 7." });
  await say("ops", { title: "Backup drive is 91% full", body: "It fills in about nine days at this rate. Say which old sets can go and I'll clear them.", needsYou: true }, OTTO);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  for (const h of [mira, jade]) { for (const s of h?.streams ?? []) s.destroy(); }
  router?.closeAllConnections?.(); router?.close();
  mira?.close(); jade?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

/** A picture of the page as it is, in the dark look and the light one. */
async function shots(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ["dark", "light"] as const) {
    await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click()); document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    await page.settle(); await sleep(150);
    writeFileSync(join(SHOTS, `${name}-${theme}.png`), await page.shot());
  }
  await page.eval(`document.documentElement.dataset.theme = "dark"`);
}
type Look = { mobile?: boolean; finger?: boolean; fit?: boolean; init?: string };
async function open(link: string, size = { width: 1440, height: 900 }, look: Look = {}) {
  const page = await chrome!.newPage(size, { scale: SHOTS ? 2 : 1, mobile: look.mobile ?? look.fit }); // (the fit works through the viewport meta, which only a mobile viewport reads)
  if (look.finger) { await page.touchOnly(); await page.smallIpadFit(look.fit ?? false); }
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  // each page starts as a fresh browser would: no layout, and the side panel's own choices (Unread only, folded sections) as they start
  await page.init(`try { for (const k of ["bwos.layout.v1", "bwos.channels.unread", "bwos.channels.closed"]) localStorage.removeItem(k); } catch {}`);
  if (look.init) await page.init(look.init);
  await page.goto(`${box.base}/${link}`);
  await page.waitFor(`document.querySelector(".app .activity .act-btn")`, "the OS on screen", 20_000);
  return page;
}
const row = (name: string) => `[...document.querySelectorAll(".ch-row")].find((r) => r.querySelector(".ellipsis")?.textContent === ${JSON.stringify(name)})`;
/** A channel opened from the side panel, once the side panel has it (its list can come in after the channel on screen). */
const openRow = async (page: Page, name: string) => { await page.waitFor(row(name), `#${name} in the side panel`); await page.click(row(name), `#${name}`); };
const rows = (page: Page) => page.eval<{ name: string; count: string | null; needs: boolean; selected: boolean }[]>(`[...document.querySelectorAll(".ch-row")].map((r) => ({
  name: r.querySelector(".ellipsis")?.textContent ?? "", count: r.querySelector(".ch-unread")?.textContent ?? null, needs: !!r.querySelector(".ch-needs"), selected: r.classList.contains("selected") }))`);
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(words)} && b.offsetParent !== null)`;
const box$ = `document.querySelector(".ch-composer textarea")`;
const tab = (name: string) => `[...document.querySelectorAll(".crew-strip button")].find((b) => b.children[1]?.textContent === ${JSON.stringify(name)})`;
/** The channels from anywhere in Crew on a computer: Updates, and its ••• menu. */
const toChannels = async (page: Page) => {
  await page.click(tab("Updates"), "Updates");
  const more = `document.querySelector('.up-page [aria-label="More"]')`;
  await page.waitFor(more, "Updates' menu");
  await page.click(more, "More");
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => i.textContent.trim() === "Open Channels")`, "Open Channels");
  await page.waitFor(`document.querySelector(".ch-row")`, "the channels");
};
/** The box's + menu: Just a note, New thread (what's picked shows in the box as a pressed button; press that to let it go). */
const way = async (page: Page, words: string, tap = false) => {
  const plus = `document.querySelector('.ch-composer [aria-label="Who it goes to"]')`;
  await (tap ? page.tap(plus, "Who it goes to") : page.click(plus, "Who it goes to"));
  await pickItem(page, words);
};
const goes = (page: Page) => page.eval<string>(`document.querySelector(".ch-goes")?.textContent ?? ""`);
const posts = (page: Page) => page.eval<{ kind: string; who: string; title: string; body: string; mark: string | null; answer: string }[]>(`[...document.querySelectorAll(".ch-post")].map((p) => ({
  kind: p.dataset.kind, who: p.querySelector(".room-who")?.textContent ?? "", title: p.querySelector(".ch-title")?.textContent ?? "",
  body: p.querySelector(":scope > .room-body")?.innerText ?? "", mark: p.querySelector(".ch-thread .chat-mark")?.textContent ?? null, answer: p.querySelector(".ch-answer")?.innerText ?? "" }))`);
async function rightClick(page: Page, element: string) {
  await page.eval(`(() => { const el = ${element}; const r = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + r.height / 2 })); })()`);
  await page.waitFor(`document.querySelector(".ctx-menu")`, "the menu");
}
const menu = (page: Page) => page.eval<string[]>(`[...document.querySelectorAll(".ctx-menu .ctx-item")].map((i) => (i.querySelector(".ctx-two > span") ?? i.querySelector(":scope > span:not(.ctx-hint):not(.ctx-tick)")).textContent.trim())`);
const pickItem = async (page: Page, label: string) => {
  await page.waitFor(`[...document.querySelectorAll(".ctx-menu .ctx-item")].some((i) => i.textContent.includes(${JSON.stringify(label)}))`, `“${label}” in the menu`);
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((i) => (i.querySelector(".ctx-two > span") ?? i.querySelector(":scope > span:not(.ctx-hint):not(.ctx-tick)")).textContent.trim() === ${JSON.stringify(label)})`, label);
};
const toastSays = (page: Page, text: string) => page.waitValue(`document.querySelector(".toast")?.textContent ?? null`, text, `the toast "${text}"`);
/** Nothing runs off the side of the window. */
const fits = (page: Page) => page.eval<boolean>(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1 && document.body.scrollWidth <= document.documentElement.clientWidth + 1`);
/** Every control a finger uses in the channels' own screens, with its height: the page and the side panel's channel list. */
const controls = (page: Page) => page.eval<{ what: string; h: number }[]>(`[...document.querySelectorAll(".ch-view button, .ch-view select, .ch-view a.ch-link, .ch-page button, .ch-page select, .ch-page input, .ch-cat button, .ch-row, .ch-filter")]
  .filter((el) => el.offsetParent !== null && !el.closest(".chat-jump")).map((el) => { const r = el.getBoundingClientRect(); const hit = el.matches(".ch-switch") ? 36 : r.height;
    return { what: (el.getAttribute("aria-label") || el.textContent.trim() || el.className).slice(0, 40), h: Math.round(hit * 10) / 10 }; })`);

test("a computer: the channels are listed by section with what's new, Catch up gathers it, and a channel shows its posts, links and Mira's reply", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open("?crew=channel");
  try {
    await page.waitFor(row("recaps"), "the channels beside the page");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll(".ch-cat-name")].map((x) => x.textContent)`), ["Inbox & Capture", "Command Center", "Research & Creative", "Operations"]);
    await page.waitFor(`${row("ops")}?.querySelector(".ch-needs")`, "Needs you on #ops");
    assert.deepEqual((await rows(page)).map((r) => [r.name, r.count, r.needs]), [["inbox", null, false], ["links", null, false], ["general", "1", false], ["recaps", "2", false], ["research", "1", false], ["studio", null, false], ["ops", null, true]]);
    assert.equal(await page.eval(`document.querySelector(".ch-filter").textContent.trim()`), "Needs you", "the heading's button says what's waiting");
    // Catch up: what needs the owner first, then the newest; each line is who and the first words
    await page.waitFor(`document.querySelector(".ch-catch .need")`, "Catch up's rows");
    assert.equal(await page.eval(`document.querySelector(".page-title").textContent`), "Catch Up");
    const cards = await page.eval<{ name: string; state: string; line: string }[]>(`[...document.querySelectorAll(".ch-catch .need")].map((c) => ({ name: c.querySelector(".title").textContent.trim(), state: c.querySelector(".need-state").textContent, line: c.querySelector(".meta").innerText.replace(/\\s+/g, " ").trim() }))`);
    assert.equal(cards[0].name, "ops");
    assert.equal(cards[0].state, "Needs you");
    assert.deepEqual(cards.map((c) => c.name).sort(), ["general", "ops", "recaps", "research"]);
    const recaps = cards.find((c) => c.name === "recaps")!;
    assert.equal(recaps.state, "2 new");
    assert.match(recaps.line, /^Mira: Week so far · /i);
    // a channel's chats with something new sit under its row, each a press that opens that chat (not only the channel)
    const chats = await page.eval<string[]>(`[...document.querySelectorAll(".ch-catch-chat")].map((b) => b.innerText.replace(/\\s+/g, " ").trim())`);
    assert.ok(chats.includes("Mira replied in a chat"), JSON.stringify(chats));
    assert.equal(await page.eval(`[...document.querySelectorAll(".ch-catch .need")].find((c) => c.querySelector(".title").textContent.trim() === "general").nextElementSibling?.className.includes("ch-catch-chat")`), true, "under its own channel");
    assert.ok(await fits(page));
    await shots(page, "desktop-catch-up");

    // one channel: its name and what it's for, the posts oldest first with the new ones under a line, links that open elsewhere
    await openRow(page, "recaps");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "recaps" && document.querySelectorAll(".ch-post").length === 2`, "#recaps on screen");
    assert.match(await page.eval(`document.querySelector(".ch-topic").textContent`), /\S/);
    const list = await posts(page);
    assert.deepEqual(list.map((p) => [p.kind, p.who, p.title]), [["post", "Mira", "Morning brief"], ["post", "Mira", "Week so far"]]);
    assert.equal(await page.eval(`document.querySelectorAll(".ch-newline").length`), 1, "one New line, above the first unread post");
    assert.equal(await page.eval(`document.querySelector(".ch-newline").nextElementSibling.querySelector(".ch-title").textContent`), "Morning brief");
    assert.equal(await page.eval(`document.querySelectorAll(".ch-post .room-body li").length`), 2, "Markdown is drawn");
    assert.deepEqual(await page.eval(`[...document.querySelectorAll("a.ch-link")].map((a) => [a.textContent.trim(), a.href, a.target, a.rel])`),
      [["reports.example/brief/today", "https://reports.example/brief/today", "_blank", "noreferrer noopener"], ["Enquiries", "https://site.example/enquiries?since=yesterday", "_blank", "noreferrer noopener"]]);
    assert.equal(await page.eval(`document.querySelector(".ch-composer textarea").placeholder`), "Message #recaps");
    assert.equal(await goes(page), "A note. Nobody answers.");
    assert.equal((await rows(page)).find((r) => r.name === "recaps")!.selected, true);
    await shots(page, "desktop-channel");
    // Mark read: the count goes, the posts stay
    await page.click(button("Mark read", `document.querySelector(".ch-top")`), "Mark read");
    await page.waitFor(`!${row("recaps")}.querySelector(".ch-unread")`, "#recaps read");
    assert.equal(await page.eval(`!!${button("Mark read", `document.querySelector(".ch-top")`)}`), false, "nothing left to mark");
    assert.equal(await page.eval(`document.querySelectorAll(".ch-post").length`), 2);
    assert.equal(await page.eval(`document.querySelectorAll(".ch-newline").length`), 0);

    // #general: the owner's message, and under it the chat with Mira: who, where it stands, what she said back
    await openRow(page, "general");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && document.querySelector(".ch-answer")`, "#general on screen");
    const g = await posts(page);
    assert.equal(g.length, 1);
    assert.deepEqual([g[0].kind, g[0].who, g[0].body, g[0].mark], ["thread", "Bruce", "What's left before the open house on Saturday?", "New"]);
    assert.match(g[0].answer, /Print the sign-in sheets/);
    assert.equal(await page.eval(`document.querySelectorAll(".ch-answer li").length`), 3);
    assert.equal(await page.eval(`document.querySelector(".ch-agent").textContent.trim()`), "Mira answers", "who answers here, under the name");
    assert.equal(await goes(page), "Goes to Mira, in this channel's running chat.");
    await shots(page, "desktop-thread");
    // Open thread: the same chat, in Crew
    await page.click(button("Open thread"), "Open thread");
    await page.waitFor(`!document.querySelector(".ch-view") && document.querySelector(".composer-bar")`, "the chat in Crew");
    await page.waitFor(`[...document.querySelectorAll(".msg, .bubble, .chat-msg, .message")].some((m) => m.textContent.includes("Confirm the coffee order")) || document.body.innerText.includes("Confirm the coffee order")`, "Mira's reply in the chat");

    // reading the chat there reads it for the channel too (a moment after it's drawn, as the Crew list has it)
    await until(async () => (await api.get("/os/api/comms/marks")).data.chats?.default?.["made-1"]?.mark, (m) => m === undefined);
    await page.goto(`${box.base}/?crew=channel`); // (straight there: Updates on the way would read the rest)
    await page.waitFor(`${row("general")} && !${row("general")}.querySelector(".ch-unread")`, "#general read");

    // the Unread button: only the channels with something new, and Catch up beside them
    await page.click(`document.querySelector(".ch-filter")`, "Unread");
    await page.waitFor(`document.querySelector(".ch-filter").getAttribute("aria-pressed") === "true" && document.querySelector(".page-title")?.textContent === "Catch Up"`, "Catch up");
    await page.waitValue(`[...document.querySelectorAll(".ch-row .ellipsis")].map((x) => x.textContent)`, ["research", "ops"], "only what's unread (general was read by opening its chat)");
    await page.waitFor(button("Mark all read"), "Mark all read on Catch up");
    await page.click(button("Mark all read"), "Mark all read");
    await toastSays(page, "Everything is marked read.");
    await page.waitFor(`document.body.innerText.includes("All caught up")`, "all caught up");
    assert.deepEqual(await rows(page), []);
    await page.click(`document.querySelector(".ch-filter")`, "Unread off");
    await page.waitFor(`document.querySelectorAll(".ch-row").length === 7`, "every channel again");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("writing: a note where nobody answers, a message Mira answers live, and New thread with another agent", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(`?crew=channel&channel=${ids.inbox}`);
  try {
    await page.waitFor(box$, "the box");
    assert.equal(await page.eval(`${button("Post", `document.querySelector(".ch-composer")`)}?.disabled`), true, "nothing typed yet");
    await page.fill(box$, "Call the sign shop about the permit");
    assert.equal(await page.eval(`${button("Post", `document.querySelector(".ch-composer")`)}.disabled`), false);
    await page.press("Enter");
    await page.waitFor(`[...document.querySelectorAll(".ch-post")].some((p) => p.textContent.includes("Call the sign shop about the permit"))`, "the note in the channel");
    assert.equal(await page.eval(`${box$}.value`), "");
    const before = sent.length;
    assert.equal(await page.eval(`[...document.querySelectorAll(".ch-post")].at(-1).querySelector(".ch-when").textContent.split(" · ")[0]`), "Note");
    // an @mention there asks that agent: the box says so before Send
    await page.fill(box$, "@Jade which permit covers a hanging sign?");
    await page.waitValue(`document.querySelector(".ch-goes").textContent`, "Starts a new chat with Jade.", "who it goes to");
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => sent.length, (n) => n === before + 1);
    assert.match(sent.at(-1)!.url, /^\/p\/jade\/api\/sessions\/made-\d+\/chat\/stream$/);
    assert.equal(sent.at(-1)!.body.input, "@Jade which permit covers a hanging sign?");
    await page.waitFor(`document.querySelector(".ch-working")`, "Jade working, in the channel");
    assert.match(await page.eval(`document.querySelector(".ch-working").textContent`), /Jade is working on a reply/);
    await page.waitFor(`[...document.querySelectorAll(".ch-thread .chat-mark")].at(-1)?.textContent === "Working"`, "the chat's own word");
    await shots(page, "desktop-working");
    answers(jade, `made-${made}`, "@Jade which permit covers a hanging sign?", "A **projecting sign permit**. The form is two pages.");
    await page.waitFor(`document.querySelector(".ch-answer")?.textContent.includes("projecting sign permit")`, "Jade's reply, without a reload");
    await page.waitFor(`[...document.querySelectorAll(".ch-thread .chat-mark")].at(-1)?.textContent === "New"`, "a new reply");

    // #general carries on its running chat with Mira; New thread starts another, with whoever is picked
    await openRow(page, "general");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && ${box$}`, "#general");
    await page.fill(box$, "Who is bringing the folding tables?");
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => sent.length, (n) => n === before + 2);
    assert.match(sent.at(-1)!.url, /^\/api\/sessions\/made-1\/chat\/stream$/, "the same chat as before");
    await page.waitFor(`document.querySelectorAll(".ch-post").length === 2 && document.querySelector(".ch-working")`, "the second message");
    assert.equal(await page.eval(`document.querySelectorAll(".ch-thread.old").length`), 1, "the earlier card steps back: one chat, its state on the newest");
    answers(mira, "made-1", "Who is bringing the folding tables?", "Sam has four in the van.");
    await page.waitFor(`[...document.querySelectorAll(".ch-answer")].at(-1)?.textContent.includes("Sam has four")`, "Mira's reply");
    await page.click(`document.querySelector('.ch-top [aria-label="More for this channel"]')`, "the channel's menu");
    await pickItem(page, "New thread");
    await page.waitFor(`document.querySelector(".ch-pick")`, "who the new thread is with");
    assert.equal(await goes(page), "Starts a new chat with Mira.");
    await page.eval(`(() => { const s = document.querySelector(".ch-pick"); s.value = "jade"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitValue(`document.querySelector(".ch-goes").textContent`, "Starts a new chat with Jade.", "Jade picked");
    await page.fill(box$, "Separate question: is the banner flame-rated?");
    const chats = made;
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => made, (n) => n === chats + 1);
    await until(() => sent.length, (n) => n === before + 3);
    assert.match(sent.at(-1)!.url, new RegExp(`^/p/jade/api/sessions/made-${made}/chat/stream$`));
    jade.send("run.completed", {}, true);
    await page.waitFor(`document.querySelectorAll(".ch-post").length === 3 && !document.querySelector(".ch-working")`, "the new thread, finished");
    assert.equal(await page.eval(`!!document.querySelector(".ch-composer .ch-mode")`), false, "back to the usual way after sending");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("the owner's menus: a new channel from the +, its settings, the right-click menu, archive and bring back", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open("?crew=channel");
  try {
    await page.waitFor(row("recaps"), "the channels");
    await page.click(`document.querySelector('[aria-label="New channel or section"]')`, "the +");
    await page.waitFor(`document.querySelector(".ctx-menu")`, "the + menu");
    assert.deepEqual(await menu(page), ["New channel", "New section"]);
    await pickItem(page, "New channel");
    await page.waitFor(`document.querySelector(".page-title")?.textContent === "New Channel"`, "the new-channel form");
    assert.equal(await page.eval(`${button("Create channel")}.disabled`), true, "it needs a name");
    await page.fill(`document.querySelector('[aria-label="Channel name"]')`, "Client Updates");
    await page.fill(`document.querySelector('[aria-label="What the channel is for"]')`, "What changed for each client this week");
    assert.equal(await page.eval(`document.querySelector(".ch-switch").disabled`), true, "nobody to answer yet");
    await page.eval(`(() => { const s = document.querySelector('[aria-label="Who answers"]'); s.value = "default"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(`document.querySelector(".ch-switch").getAttribute("aria-checked") === "true"`, "answering every message, once someone's picked");
    await shots(page, "desktop-new-channel");
    await page.click(button("Create channel"), "Create channel");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "Client Updates"`, "the new channel, open");
    await page.waitFor(row("Client Updates"), "and in the side panel");
    assert.match(await page.eval(`document.body.innerText`), /Nothing in #Client Updates yet/i);
    assert.equal(await page.eval(`document.querySelector(".ch-topic").textContent`), "What changed for each client this week");

    // the right-click menu on a channel
    await rightClick(page, row("Client Updates"));
    assert.deepEqual(await menu(page), ["Open", "Mark read", "Edit channel…", "Move up", "Move down", "Move to section…", "Archive"]);
    await pickItem(page, "Edit channel…");
    await page.waitFor(`document.querySelector(".ch-settings")`, "its settings");
    assert.match(await page.eval(`document.querySelector(".ch-address").textContent`), /#client-updates$/);
    await page.fill(`document.querySelector('.ch-settings [aria-label="Channel name"]')`, "Client News");
    await shots(page, "desktop-settings");
    await page.click(button("Save", `document.querySelector(".ch-settings")`), "Save");
    await toastSays(page, "Saved.");
    await page.waitFor(row("Client News"), "the new name in the side panel");
    assert.equal(await page.eval(`document.querySelector(".ch-name").textContent.trim()`), "Client News");
    const made1 = (await api.get("/os/api/channels")).data.channels.find((c: any) => c.name === "Client News");
    assert.equal(made1.slug, "client-news");
    assert.equal(made1.defaultAgent, "default");

    // archive (asked first), then back from Catch up
    await rightClick(page, row("Client News"));
    await pickItem(page, "Archive");
    // the OS's own question (src/components/Dialog.tsx), not the browser's
    await page.waitFor(`document.querySelector(".dlg-confirm")?.textContent.includes("Archive #Client News?") && document.querySelector(".dlg-confirm").textContent.includes("Nothing is deleted")`, "the question");
    await page.click(`[...document.querySelectorAll(".dlg-confirm button")].find((b) => b.textContent.trim() === "Archive")`, "Archive");
    await page.waitFor(`!(${row("Client News")})`, "gone from the list");
    await page.waitFor(`document.querySelector(".page-title")?.textContent === "Catch Up"`, "Catch up");
    await page.click(button("Archived channels"), "Archived channels");
    await page.waitFor(`[...document.querySelectorAll(".ch-gone")].some((g) => g.textContent.includes("Client News"))`, "the archived channel");
    await page.click(button("Bring back"), "Bring back");
    await toastSays(page, "Brought back #Client News.");
    await page.waitFor(row("Client News"), "back in the list");

    // a section's own menu, and folding it
    await rightClick(page, `[...document.querySelectorAll(".ch-cat")].find((c) => c.textContent.includes("Operations"))`);
    assert.deepEqual(await menu(page), ["New channel here", "Rename section…", "Move up", "Move down", "Archive section…"]);
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.click(`[...document.querySelectorAll(".ch-cat-toggle")].find((c) => c.textContent.includes("Operations"))`, "fold Operations");
    await page.waitFor(`!(${row("ops")})`, "its channels folded away");
    await page.click(`[...document.querySelectorAll(".ch-cat-toggle")].find((c) => c.textContent.includes("Operations"))`, "unfold");
    await page.waitFor(row("ops"), "and back");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("a Crew chat is filed into a channel from the chat list's menu, and shows there with the list's own state", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open("?crew=chat&profile=default");
  try {
    const chat = `[...document.querySelectorAll(".chat-row")].find((r) => r.querySelector(".ellipsis")?.textContent === "Flyer follow-up")`;
    await page.waitFor(chat, "the old chat in the Crew list");
    // (the menu has it once the page knows the channels, a moment after the chats)
    await until(async () => { await rightClick(page, chat); const has = (await menu(page)).includes("File in channel…"); if (!has) await page.press("Escape"); return has; }, (has) => has);
    await pickItem(page, "File in channel…");
    await page.waitFor(`[...document.querySelectorAll(".ctx-menu .ctx-item")].some((i) => i.textContent.includes("# research"))`, "the channels to pick from");
    const offered = await menu(page);
    assert.deepEqual(offered.slice(0, 2), ["# inbox", "# links"], "in the order the side panel has them");
    assert.ok(offered.indexOf("# general") < offered.indexOf("# recaps") && offered.indexOf("# recaps") < offered.indexOf("# ops"), offered.join(", "));
    await pickItem(page, "# research");
    await toastSays(page, "Filed in #research.");
    await toChannels(page);
    await openRow(page, "research");
    await page.waitFor(`document.querySelector('.ch-post[data-kind="filed"]')`, "the filed chat's card");
    assert.equal(await page.eval(`document.querySelector('.ch-post[data-kind="filed"] .ch-thread-who').textContent`), "Flyer follow-up");
    assert.equal(await page.eval(`document.querySelector('.ch-post[data-kind="filed"] .ch-when').textContent.split(" · ")[0]`), "Filed chat");
    // a new reply in that chat is New here too
    mira.say("flyer", "assistant", "The proofs are ready to pick up.");
    await page.waitFor(`document.querySelector('.ch-post[data-kind="filed"] .chat-mark')?.textContent === "New"`, "the chat's new reply, on its card", 15_000);
    await page.waitFor(`${row("research")}.querySelector(".ch-unread")`, "and counted on the channel");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("what an agent sends is drawn as text: code stays code, nothing runs, and a link opens outside the OS", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(`?crew=channel&channel=${ids.research}`);
  try {
    await page.waitFor(`[...document.querySelectorAll(".ch-title")].some((t) => t.textContent === "What the page had")`, "the post");
    const seen = await page.eval<{ code: string; imgs: number; scripts: number; pwned: boolean; bold: number }>(`(() => { const p = [...document.querySelectorAll(".ch-post")].find((x) => x.textContent.includes("What the page had"));
      return { code: p.querySelector("pre")?.textContent ?? "", imgs: p.querySelectorAll(".room-body img").length, scripts: p.querySelectorAll("script, iframe, style").length, pwned: "__pwned" in window, bold: p.querySelectorAll(".room-body b").length }; })()`);
    assert.match(seen.code, /<img src=x onerror="window\.__pwned = 1">/, "shown as written");
    assert.deepEqual([seen.imgs, seen.scripts, seen.pwned, seen.bold], [0, 0, false, 0]);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

for (const [name, size] of [["ipad-portrait", { width: 834, height: 1194 }], ["ipad-landscape", { width: 1194, height: 834 }]] as const) {
  test(`an iPad (${name.replace("ipad-", "")}, a finger): a channel and Catch up fit, and every control is a finger's size`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await open(`?crew=channel&channel=${ids.general}`, size, { finger: true });
    try {
      await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && document.querySelector(".ch-answer")`, "#general");
      await page.settle();
      assert.ok(await fits(page), "nothing runs off the side");
      const small = (await controls(page)).filter((c) => c.h < 35.5);
      assert.deepEqual(small, [], `under a finger's 36: ${JSON.stringify(small)}`);
      // the box sits over the end of the feed, inside the window
      const at = await page.eval<{ bottom: number; h: number; right: number; w: number }>(`(() => { const r = document.querySelector(".ch-composer .composer-box").getBoundingClientRect(); return { bottom: r.bottom, h: innerHeight, right: r.right, w: innerWidth }; })()`);
      assert.ok(at.bottom <= at.h && at.right <= at.w, JSON.stringify(at));
      await shots(page, `${name}-channel`);
      // its settings, opened in place
      await page.tap(`document.querySelector('.ch-top [aria-label="More for this channel"]')`, "the channel's menu");
      await pickItem(page, "Channel settings");
      await page.waitFor(`document.querySelector(".ch-settings")`, "the settings");
      // the settings have the pane to themselves: the feed and the box are put away, not cut across
      const under = await page.eval<{ feed: boolean; box: boolean; bottom: number; h: number }>(`(() => { const shown = (el) => !!el && el.getClientRects().length > 0; const r = document.querySelector(".ch-settings").getBoundingClientRect();
        return { feed: shown(document.querySelector(".ch-view > .studio-grid")), box: shown(document.querySelector(".ch-composer")), bottom: r.bottom, h: innerHeight }; })()`);
      assert.deepEqual([under.feed, under.box], [false, false], "nothing of the feed shows under the settings");
      assert.ok(under.bottom <= under.h + 1, `the settings end inside the window: ${JSON.stringify(under)}`);
      // each row is as tall as its words and its control, stacked or side by side, and Save is on screen without scrolling
      const laid = await page.eval<{ rows: number[]; save: number; wide: number[]; pane: number }>(`(() => { const set = document.querySelector(".ch-settings");
        return { rows: [...set.querySelectorAll(".set-row")].map((r) => Math.round(r.getBoundingClientRect().height)), save: Math.round(${button("Save", `document.querySelector(".ch-settings")`)}.getBoundingClientRect().bottom),
          wide: [...set.querySelectorAll(".ch-in")].map((i) => Math.round(i.getBoundingClientRect().width)), pane: Math.round(set.querySelector(".ch-fields").getBoundingClientRect().width) }; })()`);
      assert.ok(laid.rows.every((h) => h <= 150), `no row is stretched: ${laid.rows}`);
      assert.ok(laid.save <= under.h, `Save is on screen: ${laid.save} of ${under.h}`);
      if (name === "ipad-portrait") assert.ok(laid.wide.every((w) => w >= laid.pane - 80), `stacked, each field takes the row's width: ${laid.wide} of ${laid.pane}`);
      const smallSet = (await controls(page)).filter((c) => c.h < 35.5);
      assert.deepEqual(smallSet, [], `settings, under 36: ${JSON.stringify(smallSet)}`);
      assert.ok(await fits(page));
      await shots(page, `${name}-settings`);
      await page.tap(button("Close", `document.querySelector(".ch-settings")`), "Close");
      await page.waitFor(`!document.querySelector(".ch-settings") && document.querySelector(".ch-composer").getClientRects().length > 0 && document.querySelector(".ch-answer").getClientRects().length > 0`, "the feed and the box, back");
      // Catch up
      await page.tap(`document.querySelector(".ch-filter")`, "Unread");
      await page.waitFor(`document.querySelector(".page-title")?.textContent === "Catch Up" && document.querySelector(".ch-catch .need")`, "Catch up");
      const smallCatch = (await controls(page)).filter((c) => c.h < 35.5);
      assert.deepEqual(smallCatch, [], `Catch up, under 36: ${JSON.stringify(smallCatch)}`);
      assert.ok(await fits(page));
      await shots(page, `${name}-catch-up`);
      // a long press on a channel opens its menu, as a right-click does
      await page.tap(`document.querySelector(".ch-filter")`, "Unread off");
      await page.waitFor(row("inbox"), "every channel");
      await page.longPress(row("recaps"));
      await page.waitFor(`document.querySelector(".ctx-menu")`, "the menu on a long press");
      assert.ok((await menu(page)).includes("Edit channel…"));
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}

test("an iPad with the small-iPad fit on: the same channel still fits, with a finger's sizes", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(`?crew=channel&channel=${ids.general}`, { width: 820, height: 1180 }, { finger: true, fit: true });
  try {
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && document.querySelector(".ch-answer")`, "#general");
    assert.equal(await page.eval(`document.documentElement.hasAttribute("data-fit")`), true, "the fit is on");
    assert.ok(await fits(page));
    const small = (await controls(page)).filter((c) => c.h < 35.5);
    assert.deepEqual(small, [], `under 36 with the fit on: ${JSON.stringify(small)}`);
    await shots(page, "ipad-fit-channel");
  } finally { await page.close(); }
});

test("a phone: Catch up, the channels in the side panel, a channel with its box, all inside the screen", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open("?crew=channel", { width: 390, height: 844 }, { mobile: true, finger: true });
  try {
    await page.waitFor(`document.querySelector(".page-title")?.textContent === "Catch Up"`, "Catch up");
    await page.settle();
    assert.ok(await fits(page), "Catch up fits");
    await shots(page, "phone-catch-up");
    // the list is behind the side panel's button
    await page.tap(`document.querySelector('.titlebar [title^="Show side panel"]')`, "Show side panel");
    await page.waitFor(`${row("recaps")} && ${row("recaps")}.getBoundingClientRect().width > 0`, "the channels");
    await page.eval(`${row("ops")}.scrollIntoView({ block: "center" })`);
    await shots(page, "phone-side-panel");
    await page.tap(row("general"), "#general");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && !document.querySelector(".center-body[inert]")`, "#general, the side panel closed");
    await page.waitFor(`document.querySelector(".ch-answer")`, "its posts");
    await page.settle();
    assert.ok(await fits(page), "the channel fits");
    const at = await page.eval<{ bottom: number; h: number; left: number; right: number; w: number }>(`(() => { const r = document.querySelector(".ch-composer .composer-box").getBoundingClientRect(); return { bottom: r.bottom, h: innerHeight, left: r.left, right: r.right, w: innerWidth }; })()`);
    assert.ok(at.bottom <= at.h && at.left >= 0 && at.right <= at.w, `the box is inside the screen: ${JSON.stringify(at)}`);
    // who answers here, and the header on one row: its buttons on screen, a finger's size, level with each other
    assert.equal(await page.eval(`document.querySelector(".ch-top .ch-agent").textContent.trim()`), "Mira answers");
    const tools = await page.eval<{ what: string; right: number; mid: number; h: number }[]>(`[...document.querySelectorAll(".ch-top button")].map((b) => { const r = b.getBoundingClientRect(); return { what: b.getAttribute("aria-label") ?? b.textContent.trim(), right: r.right, mid: Math.round(r.top + r.height / 2), h: Math.round(r.height) }; })`);
    assert.deepEqual(tools.map((b) => b.what), ["Mark read", "More for this channel"]);
    assert.ok(tools.every((b) => b.right <= 390 && b.h >= 36), `on screen and a finger's size: ${JSON.stringify(tools)}`);
    assert.ok(Math.abs(tools[0].mid - tools[1].mid) <= 1, `level with each other: ${JSON.stringify(tools)}`);
    await shots(page, "phone-channel");
    // typing a note on a phone
    await way(page, "Just a note", true);
    await page.fill(box$, "Buy tape");
    await page.tap(button("Post", `document.querySelector(".ch-composer")`), "Post");
    await page.waitFor(`[...document.querySelectorAll(".ch-post")].some((p) => p.textContent.includes("Buy tape"))`, "the note");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

// ── answers held on their way back, a live stream that drops ─────────────────────────────────────────────────────────
// Runs before any of the page's scripts. `window.__hold(url, method)` says which answers to keep back once the server
// has given them (the request itself has gone and been answered: only the page hasn't got it yet); `__held` is those,
// each with a `release()`. The page's live stream can be dropped and brought back the way a browser does by itself:
// a new connection to the same address, with the listeners the page had.
const HOLD = `(() => {
  const real = window.fetch.bind(window);
  window.__held = []; window.__hold = null;
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url, method = String((init && init.method) || (typeof input === "object" && input.method) || "GET").toUpperCase();
    const r = await real(input, init);
    if (!(window.__hold && window.__hold(url, method))) return r;
    // kept back with its body already read, and handed over as an answer that has all of it: the moment it's let go the
    // page has it, in the same turn (a real Response's body takes another turn to read, even from memory)
    const text = await r.text();
    await new Promise((release) => window.__held.push({ url, method, release }));
    return { ok: r.ok, status: r.status, statusText: r.statusText, headers: r.headers, url: r.url, text: () => Promise.resolve(text), json: () => Promise.resolve().then(() => JSON.parse(text)), clone() { return this; } };
  };
  const Real = window.EventSource;
  window.__streams = [];
  class Stream {
    constructor(url) { this.url = url; this.heard = []; this.onerror = null; this.open(); window.__streams.push(this); }
    open() { this.real = new Real(this.url); for (const [n, f] of this.heard) this.real.addEventListener(n, f); this.real.onerror = (e) => this.onerror && this.onerror(e); }
    addEventListener(n, f) { this.heard.push([n, f]); this.real.addEventListener(n, f); }
    removeEventListener(n, f) { this.real.removeEventListener(n, f); }
    get readyState() { return this.real.readyState; }
    close() { this.real.close(); }
  }
  Stream.CONNECTING = 0; Stream.OPEN = 1; Stream.CLOSED = 2;
  window.EventSource = Stream;
  window.__drop = () => window.__streams.forEach((s) => s.real.close());
  window.__back = () => window.__streams.forEach((s) => s.open());
})()`;
const release = (page: Page) => page.eval(`(() => { window.__hold = null; window.__held.splice(0).forEach((h) => h.release()); })()`);
const titles = (page: Page) => page.eval<string[]>(`[...document.querySelectorAll(".ch-title")].map((t) => t.textContent)`);
const named = (name: string) => `document.querySelector(".ch-name")?.textContent.trim() === ${JSON.stringify(name)} && ${box$}`;

test("a reply is drawn with nothing that fetches: no picture however it's written, and only web links are links", { skip: SKIP, timeout: 60_000 }, async () => {
  // somewhere a picture would be fetched from, counting who asks
  let hits = 0;
  const pixel = createServer((_q, res) => { hits++; res.writeHead(200, { "content-type": "image/png" }); res.end(); });
  await new Promise<void>((r) => pixel.listen(0, "127.0.0.1", () => r()));
  const at = `http://127.0.0.1:${(pixel.address() as any).port}`;
  const made0 = (await api.post("/os/api/channels", { name: "Pictures", sectionId: (await api.get("/os/api/channels")).data.sections[0].id, defaultAgent: "default" })).data;
  const page = await open(`?crew=channel&channel=${made0.id}`);
  try {
    await page.waitFor(named("Pictures"), "the channel");
    const before = sent.length;
    await page.fill(box$, "Show me the banner");
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => sent.length, (n) => n === before + 1);
    const reply = [`Here it is: ![banner](${at}/inline.png) and ![by ref][pic] and ![shortcut]`, "", `<img src="${at}/raw.png" onerror="window.__pwned = 1"> <picture><source srcset="${at}/set.png"></picture>`,
      `<video poster="${at}/poster.png" src="${at}/clip.mp4"></video> <svg><image href="${at}/svg.png"/></svg> <iframe src="${at}/frame"></iframe>`, "",
      "Read [the brief](https://reports.example/brief), [mail me](mailto:sam@shop.example), [run](javascript:window.__pwned=2) or [here](/os/api/channels).", "",
      `[pic]: ${at}/ref.png`, `[shortcut]: ${at}/shortcut.png`].join("\n");
    answers(mira, `made-${made}`, "Show me the banner", reply);
    await page.waitFor(`document.querySelector(".ch-answer")?.textContent.includes("Read the brief")`, "the reply, drawn");
    await sleep(500);
    const seen = await page.eval<{ fetching: number; links: [string, string, string, string][]; words: string; pwned: boolean }>(`(() => { const a = document.querySelector(".ch-answer");
      return { fetching: a.querySelectorAll("img, picture, source, video, audio, svg, image, iframe, object, embed, [src], [srcset], [poster]").length,
        links: [...a.querySelectorAll("a[href]")].map((x) => [x.textContent, x.getAttribute("href"), x.target, x.rel]), words: a.innerText, pwned: "__pwned" in window }; })()`);
    assert.equal(seen.fetching, 0, "nothing in the reply can fetch");
    assert.deepEqual(seen.links, [["the brief", "https://reports.example/brief", "_blank", "noreferrer noopener"]], "one thing goes anywhere: the web address");
    assert.ok(/mail me/.test(seen.words) && /run/.test(seen.words) && /here/.test(seen.words), "the other links' words stay, as words");
    assert.equal(seen.pwned, false);
    assert.equal(hits, 0, "and nothing was asked of the picture's server");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); pixel.closeAllConnections?.(); pixel.close(); await api.patch(`/os/api/channels/${made0.id}`, { archived: true }); }
});

test("a chat that can't be written in from the OS is a card to open, with no Reply", { skip: SKIP, timeout: 60_000 }, async () => {
  mira.session("discord-1", "discord", "From Discord"); mira.say("discord-1", "user", "ping from Discord", now() - 900); mira.say("discord-1", "assistant", "pong", now() - 890);
  const filed = await api.post(`/os/api/channels/${ids.links}/file`, { profile: "default", session: "discord-1", title: "From Discord" });
  assert.equal(filed.status, 200, JSON.stringify(filed.data));
  const page = await open(`?crew=channel&channel=${ids.links}`);
  try {
    const card = `[...document.querySelectorAll('.ch-post[data-kind="filed"]')].find((p) => p.textContent.includes("From Discord"))`;
    await page.waitFor(card, "the Discord chat's card");
    assert.ok(await page.eval(`!!${button("Open thread", card)}`), "it still opens in Crew");
    assert.equal(await page.eval(`!!${button("Reply", card)}`), false, "and there's nothing to reply with");
    await rightClick(page, card);
    assert.deepEqual(await menu(page), ["Open thread", "Take off the channel…"]);
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    // the server says the same to anything that asks anyway
    const r = await api.post(`/os/api/channels/${ids.links}/posts`, { text: "hello?", reply: filed.data.post.id });
    assert.equal(r.status, 409);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.del(`/os/api/channels/${ids.links}/posts/${filed.data.post.id}`); }
});

test("what's typed stays with its channel across a switch and a reload, and only what was sent leaves the box", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(`?crew=channel&channel=${ids.inbox}`, undefined, { init: HOLD });
  try {
    await page.waitFor(named("inbox"), "#inbox");
    await page.fill(box$, "half a thought for the inbox");
    await openRow(page, "links");
    await page.waitFor(named("links"), "#links");
    assert.equal(await page.eval(`${box$}.value`), "", "another channel's box is its own");
    await page.fill(box$, "a link to keep, later");
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox again");
    await page.waitValue(`${box$}.value`, "half a thought for the inbox", "the draft is where it was left");
    // a reload keeps both (they're this tab's)
    await page.goto(`${box.base}/?crew=channel&channel=${ids.links}`);
    await page.waitFor(named("links"), "#links after a reload");
    await page.waitValue(`${box$}.value`, "a link to keep, later", "the draft after a reload");
    // typing while a send is on its way: only what was sent leaves the box
    await page.fill(box$, "First thing");
    await page.eval(`window.__hold = (url, method) => method === "POST" && /\\/posts$/.test(url)`);
    await page.click(button("Post", `document.querySelector(".ch-composer")`), "Post");
    await page.waitFor(`window.__held.length === 1`, "the send, on its way");
    await page.eval(`(() => { const b = ${box$}; b.focus(); b.setSelectionRange(b.value.length, b.value.length); })()`);
    await page.type(" and a second thought");
    await page.waitValue(`${box$}.value`, "First thing and a second thought", "typed while the send is out");
    await release(page);
    await page.waitFor(`[...document.querySelectorAll(".ch-post > .room-body")].some((p) => p.innerText.trim() === "First thing")`, "what was sent, in the channel");
    await page.waitValue(`${box$}.value`, "and a second thought", "what was typed meanwhile is still in the box");
    // a send that comes back after the owner moved to another channel clears its own box, never the one on screen
    await page.eval(`window.__hold = (url, method) => method === "POST" && /\\/posts$/.test(url)`);
    await page.click(button("Post", `document.querySelector(".ch-composer")`), "Post");
    await page.waitFor(`window.__held.length === 1`, "the second send, on its way");
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox, while #links is still sending");
    await release(page);
    await until(async () => (await feed("links")).posts.map((p: any) => p.body), (b) => b.includes("and a second thought"));
    await sleep(300);
    assert.equal(await page.eval(`${box$}.value`), "half a thought for the inbox", "#inbox's draft wasn't touched");
    await openRow(page, "links");
    await page.waitFor(named("links"), "#links");
    await page.waitValue(`${box$}.value`, "", "and #links' box is empty: its draft was the one sent");
    assert.deepEqual((await feed("links")).posts.filter((p: any) => p.by === "owner").map((p: any) => p.body).slice(-2), ["First thing", "and a second thought"]);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("an open channel never goes backwards: an older answer that comes back late changes nothing, and it's read again when the live stream comes back", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await open(`?crew=channel&channel=${ids.studio}`, undefined, { init: HOLD });
  try {
    await page.waitFor(named("studio"), "#studio");
    assert.deepEqual(await titles(page), []);
    // the next reading of this channel is kept back on its way to the page
    await page.eval(`window.__hold = (url, method) => method === "GET" && url.includes("/os/api/channels/${ids.studio}") && !window.__held.length`);
    await say("studio", { title: "First", body: "One." });
    await page.waitFor(`window.__held.length === 1`, "the first reading, on its way");
    await say("studio", { title: "Second", body: "Two." });
    await page.waitValue(`[...document.querySelectorAll(".ch-title")].map((t) => t.textContent)`, ["First", "Second"], "the newer reading, shown");
    // the older one arrives now, holding only the first post
    await release(page);
    await sleep(500);
    assert.deepEqual(await titles(page), ["First", "Second"], "it didn't put the older posts over the newer");
    // the live stream goes: what's posted meanwhile isn't heard
    await page.eval(`window.__drop()`);
    await sleep(300);
    await say("studio", { title: "Third", body: "Three." });
    await sleep(900);
    assert.deepEqual(await titles(page), ["First", "Second"], "(nothing heard while it's down)");
    // and comes back: the channel is read again, without a reload of the page
    await page.eval(`window.__back()`);
    await page.waitValue(`[...document.querySelectorAll(".ch-title")].map((t) => t.textContent)`, ["First", "Second", "Third"], "caught up when the stream came back");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("a reply that lands in the channel on screen raises no notice; with the owner somewhere else it does", { skip: SKIP, timeout: 120_000 }, async () => {
  const replies = async () => ((await api.get("/os/api/notify?limit=200")).data.items as any[]).filter((n) => n.title === "Mira replied").length;
  const made0 = (await api.post("/os/api/channels", { name: "Front Desk", sectionId: (await api.get("/os/api/channels")).data.sections[0].id, defaultAgent: "default" })).data;
  const page = await open(`?crew=channel&channel=${made0.id}`);
  try {
    await page.waitFor(named("Front Desk"), "the channel");
    assert.deepEqual(await page.eval(`[document.hasFocus(), document.visibilityState]`), [true, "visible"], "(this tab is the one in front)");
    await sleep(400); // (the tab has said where it is)
    const was = await replies(), before = sent.length;
    await page.fill(box$, "Is the banner up?");
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => sent.length, (n) => n === before + 1);
    const chat = `made-${made}`;
    answers(mira, chat, "Is the banner up?", "It is, since nine.");
    await page.waitFor(`document.querySelector(".ch-answer")?.textContent.includes("since nine")`, "the reply, in the channel");
    await sleep(500);
    assert.equal(await replies(), was, "nothing raised for a reply the owner watched land");
    assert.ok(!(await page.eval<string>(`document.body.innerText`)).includes("Mira replied"), "and no banner over the page");
    // the next one lands while another channel is on screen: told
    await page.fill(box$, "And the lights?");
    await page.click(button("Send", `document.querySelector(".ch-composer")`), "Send");
    await until(() => sent.length, (n) => n === before + 2);
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox on screen");
    await sleep(500); // (and the tab has said so)
    answers(mira, chat, "And the lights?", "On a timer.");
    await until(replies, (n) => n === was + 1);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.patch(`/os/api/channels/${made0.id}`, { archived: true }); }
});

/** A channel of its own with one chat with Mira in it, asked and answered: its id and the chat's. */
async function answeredChannel(name: string, asked: string, reply: string) {
  const ch = (await api.post("/os/api/channels", { name, sectionId: (await api.get("/os/api/channels")).data.sections[0].id, defaultAgent: "default" })).data;
  const at = sent.length;
  assert.equal((await api.post(`/os/api/channels/${ch.id}/posts`, { text: asked })).status, 200);
  await until(() => sent.length, (n) => n === at + 1);
  const sid = /^\/api\/sessions\/(made-\d+)\/chat\/stream$/.exec(sent.at(-1)!.url)![1];
  answers(mira, sid, asked, reply);
  await until(async () => (await api.get(`/os/api/channels/${ch.id}`)).data.posts.at(-1)?.answer?.state, (s) => s === "done");
  return { id: ch.id as string, sid };
}
const composer = `document.querySelector(".ch-composer")`;
const pressed = (words: string) => `${button(words, composer)}?.getAttribute("aria-pressed") ?? "false"`;

test("Reply is offered only for a chat Hermes' own database vouches for: missing or unreadable, there's no Reply, and a reply kept in the box says so and won't send", { skip: SKIP, timeout: 120_000 }, async () => {
  const db = join(box.dir, "home", ".hermes", "state.db"); // Mira's
  const { id, sid } = await answeredChannel("Vouched", "Are the chairs booked?", "Booked for Friday.");
  const card = `document.querySelector('.ch-post[data-kind="thread"]')`, link = `${box.base}/?crew=channel&channel=${id}`;
  const page = await open(`?crew=channel&channel=${id}`);
  try {
    await page.waitFor(`${named("Vouched")} && ${button("Reply", card)}`, "Reply, while Hermes vouches for the chat");
    await page.click(button("Reply", card), "Reply");
    await page.waitFor(`document.querySelector(".ch-replying")`, "replying in Mira's chat");
    await page.fill(box$, "Then book the tables too.");
    await page.waitValue(`document.querySelector(".ch-goes").textContent`, "Goes to Mira, in that chat.", "the reply destination after the agent list loads");
    const cases: [string, () => void, () => void][] = [
      ["isn't there", () => renameSync(db, `${db}.away`), () => renameSync(`${db}.away`, db)],
      ["can't be opened", () => chmodSync(db, 0), () => chmodSync(db, 0o644)],
    ];
    for (const [why, shut, back] of cases) {
      shut();
      try {
        await page.goto(link);
        await page.waitFor(`${named("Vouched")} && ${card} && ${button("Open thread", card)}`, `the channel, while Mira's database ${why}`);
        await page.settle();
        assert.equal(await page.eval(`!!${button("Reply", card)}`), false, `database ${why}: no Reply`);
        await rightClick(page, card);
        assert.deepEqual(await menu(page), ["Open thread", "Take off the channel…"], `database ${why}: no Reply in the menu either`);
        await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
        // the reply kept in the box, with its words: said plainly, and Send won't
        await page.waitFor(`document.querySelector(".ch-replying") && ${box$}.value === "Then book the tables too."`, "the kept reply and its words");
        await page.waitValue(`document.querySelector(".ch-goes").textContent`, "That chat with Mira can't be written in from here right now.", "what the box says");
        assert.equal(await page.eval(`${button("Send", composer)}.disabled`), true);
        const before = sent.length;
        await page.eval(`${box$}.focus()`);
        await page.press("Enter");
        await sleep(400);
        assert.equal(sent.length, before, `database ${why}: nothing was sent`);
      } finally { back(); }
    }
    // vouched for again: Reply is back, and the kept reply goes into that very chat
    await page.goto(link);
    await page.waitFor(`${named("Vouched")} && ${button("Reply", card)}`, "Reply again");
    await page.waitValue(`document.querySelector(".ch-goes").textContent`, "Goes to Mira, in that chat.", "what the box says");
    const before = sent.length;
    await page.click(button("Send", composer), "Send");
    await until(() => sent.length, (n) => n === before + 1);
    assert.match(sent.at(-1)!.url, new RegExp(`^/api/sessions/${sid}/chat/stream$`));
    assert.equal(sent.at(-1)!.body.input, "Then book the tables too.");
    answers(mira, sid, "Then book the tables too.", "Tables booked as well.");
    await page.waitFor(`!document.querySelector(".ch-replying") && ${box$}.value === ""`, "the box let go of the reply it sent");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.patch(`/os/api/channels/${id}`, { archived: true }); }
});

test("where a message goes stays with its channel like the words do: Just a note, New thread and a reply survive a switch and a reload, and a send lets go of them only while they're still what was sent", { skip: SKIP, timeout: 120_000 }, async () => {
  const { id, sid } = await answeredChannel("Routes", "Is the van free Friday?", "It is.");
  const link = `${box.base}/?crew=channel&channel=${id}`, head = `[...document.querySelectorAll('.ch-post[data-kind="thread"]')].at(-1)`;
  const answered = (n: number) => until(async () => (await api.get(`/os/api/channels/${id}`)).data.posts.filter((p: any) => p.kind === "thread" && p.answer?.state === "done").length, (x) => x === n);
  const replying = () => page.eval<boolean>(`!!document.querySelector(".ch-replying")`);
  const holdSend = () => page.eval(`window.__hold = (url, method) => method === "POST" && /\\/posts$/.test(url)`);
  const page = await open(`?crew=channel&channel=${id}`, undefined, { init: HOLD });
  try {
    await page.waitFor(named("Routes"), "#Routes");
    // Just a note here, New thread in #inbox: each box keeps its own
    await way(page, "Just a note");
    await page.waitValue(pressed("Just a note"), "true", "Just a note");
    assert.equal(await goes(page), "A note. Nobody answers.");
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox");
    assert.equal(await page.eval(pressed("Just a note")), "false", "another channel's box is its own");
    await way(page, "New thread");
    await page.waitValue(pressed("New thread"), "true", "New thread in #inbox");
    await openRow(page, "Routes");
    await page.waitFor(named("Routes"), "#Routes again");
    await page.waitValue(pressed("Just a note"), "true", "Just a note, where it was left");
    // a reload keeps both (they're this tab's, like the words)
    await page.goto(link);
    await page.waitFor(named("Routes"), "#Routes after a reload");
    await page.waitValue(pressed("Just a note"), "true", "Just a note after a reload");
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox after a reload");
    await page.waitValue(pressed("New thread"), "true", "#inbox's New thread after a reload");
    await page.click(`${composer}.querySelector(".ch-mode")`, "New thread, off again");
    await page.waitValue(pressed("New thread"), "false", "#inbox back as it was");
    await openRow(page, "Routes");
    await page.waitFor(named("Routes"), "#Routes");
    // sent as it is: the box goes back to the usual way
    await page.fill(box$, "Pack the extension cords");
    await page.click(button("Post", composer), "Post");
    await page.waitFor(`[...document.querySelectorAll(".ch-post > .room-body")].some((p) => p.innerText.trim() === "Pack the extension cords")`, "the note");
    await page.waitValue(pressed("Just a note"), "false", "back to the usual way once it went");
    // changed while it was on its way: what was picked meanwhile is the next message's, and stays
    await way(page, "Just a note");
    await page.fill(box$, "And the ladder");
    await holdSend();
    await page.click(button("Post", composer), "Post");
    await page.waitFor(`window.__held.length === 1`, "the note, on its way");
    await way(page, "New thread");
    await release(page);
    await page.waitFor(`[...document.querySelectorAll(".ch-post > .room-body")].some((p) => p.innerText.trim() === "And the ladder")`, "the second note");
    await sleep(300);
    assert.equal(await page.eval(pressed("New thread")), "true", "New thread, picked while the note was on its way, stays");
    assert.equal(await goes(page), "Starts a new chat with Mira.");
    assert.equal((await api.get(`/os/api/channels/${id}`)).data.posts.at(-1).kind, "post", "and what went was the note it was when it was sent");
    await page.click(`${composer}.querySelector(".ch-mode")`, "New thread, off again");
    await page.waitValue(pressed("New thread"), "false", "the usual way");
    // a reply: kept across a switch and a reload, with the chat it goes into
    await page.click(button("Reply", head), "Reply");
    await page.waitFor(`document.querySelector(".ch-replying")`, "replying");
    await openRow(page, "inbox");
    await page.waitFor(named("inbox"), "#inbox");
    assert.equal(await replying(), false, "#inbox replies in nothing");
    await openRow(page, "Routes");
    await page.waitFor(`${named("Routes")} && document.querySelector(".ch-replying")`, "still replying in Mira's chat");
    await page.goto(link);
    await page.waitFor(`${named("Routes")} && document.querySelector(".ch-replying")`, "still replying after a reload");
    // the agents' names come in a moment after the page (until then the hint names the profile)
    await until(() => goes(page), (t) => t === "Goes to Mira, in that chat.");
    // stopped, and a note picked, while the reply was on its way: the reply went where it was meant to, the note stays picked
    let at = sent.length;
    await page.fill(box$, "Also the dolly");
    await holdSend();
    await page.click(button("Send", composer), "Send");
    await page.waitFor(`window.__held.length === 1`, "the reply, on its way");
    await page.click(`document.querySelector('.ch-replying button[aria-label="Stop replying"]')`, "Stop replying");
    await way(page, "Just a note");
    await release(page);
    await until(() => sent.length, (n) => n === at + 1);
    assert.match(sent.at(-1)!.url, new RegExp(`^/api/sessions/${sid}/chat/stream$`), "the reply went into the chat it was meant for");
    await page.waitValue(`${box$}.value`, "", "what was sent left the box");
    await sleep(300);
    assert.equal(await replying(), false);
    assert.equal(await page.eval(pressed("Just a note")), "true", "the note picked meanwhile stays");
    answers(mira, sid, "Also the dolly", "The dolly is in the van.");
    await answered(2);
    await page.click(`${composer}.querySelector(".ch-mode")`, "Just a note, off again");
    // a reply sent as it is: let go once it went
    await page.waitFor(button("Reply", head), "Reply on the newest card");
    await page.click(button("Reply", head), "Reply");
    await page.waitFor(`document.querySelector(".ch-replying")`, "replying");
    await page.fill(box$, "Thanks");
    at = sent.length;
    await page.click(button("Send", composer), "Send");
    await until(() => sent.length, (n) => n === at + 1);
    await page.waitFor(`!document.querySelector(".ch-replying")`, "the reply let go once it went");
    assert.equal(await page.eval(pressed("Just a note")), "false");
    answers(mira, sid, "Thanks", "Any time.");
    await answered(3);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.patch(`/os/api/channels/${id}`, { archived: true }); }
});

test("demo mode switched on while a live answer is on its way: this OS's channels never show up in it", { skip: SKIP, timeout: 120_000 }, async () => {
  const made0 = (await api.post("/os/api/channels", { name: "Zebra Crossing", sectionId: (await api.get("/os/api/channels")).data.sections[0].id })).data;
  const page = await open("?crew=channel", undefined, { init: HOLD });
  try {
    await page.waitFor(row("Zebra Crossing"), "this OS's own channels");
    // the page watches itself: one of this OS's channels drawn while demo mode is on is counted, however briefly it shows.
    // And the newest answer still on its way lands in the very moment demo mode comes on: after the switch, before the
    // page has asked again (the moment a live list used to get in)
    await page.eval(`(() => {
      window.__leaks = 0;
      new MutationObserver(() => { if (document.querySelector(".app.demo") && document.body.textContent.includes("Zebra Crossing")) window.__leaks++; })
        .observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
      window.addEventListener("click", (e) => { if (/Turn demo mode on/.test(e.target.closest?.(".palette-item")?.textContent ?? "") && window.__held.length) window.__held.pop().release(); });
    })()`);
    // two readings of the channels are kept back on their way to the page
    await page.eval(`window.__hold = (url, method) => method === "GET" && /\\/os\\/api\\/channels(\\?|$)/.test(url)`);
    await say("recaps", { title: "While nobody looked", body: "Something new." });
    await page.waitFor(`window.__held.length >= 1`, "a live answer, on its way");
    await say("recaps", { title: "And again", body: "Something newer." });
    await page.waitFor(`window.__held.length >= 2`, "a newer live answer, on its way");
    await page.eval(`window.__hold = null`);
    // (its button is in the title bar only while it's on: it comes on from Search)
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))`);
    await page.waitFor(`document.querySelector(".palette-field")`, "Search");
    await page.fill(`document.querySelector(".palette-field")`, "demo mode", "Search");
    await page.click(`[...document.querySelectorAll(".palette-item")].find((x) => /Turn demo mode on/.test(x.textContent))`, "demo mode on");
    await page.waitFor(`document.querySelector(".app.demo") && document.querySelector(".crew-strip")`, "demo mode's own Crew");
    await toChannels(page);
    await page.waitFor(`!(${row("Zebra Crossing")})`, "demo mode's own channels");
    assert.equal(await page.eval(`window.__held.length`), 1, "(the newer answer landed as demo mode came on)");
    const sample = (await rows(page)).map((r) => r.name);
    assert.ok(sample.length >= 5 && !sample.includes("Zebra Crossing"), sample.join(", "));
    assert.equal(await page.eval(`window.__leaks`), 0, "not for a moment as demo mode came on");
    // the older answer lands later, with every real channel in it
    await page.eval(`window.__held.splice(0).forEach((h) => h.release())`);
    await sleep(800);
    assert.equal(await page.eval(`window.__leaks`), 0, "nor when the older answer lands");
    assert.deepEqual((await rows(page)).map((r) => r.name), sample, "the sample channels, still");
    const words = await page.eval<string>(`document.body.innerText`);
    assert.ok(!words.includes("Zebra Crossing") && !words.includes("While nobody looked"), "nothing of this OS's on screen");
    // out of demo mode again, the real ones are back
    await page.click(`document.querySelector(".demo-toggle")`, "demo mode off");
    await page.waitFor(`!document.querySelector(".app.demo") && document.querySelector(".crew-strip")`, "Crew again");
    if (!(await page.eval(`!!document.querySelector(".ch-row")`))) await toChannels(page);
    await page.waitFor(row("Zebra Crossing"), "this OS's channels again");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await api.patch(`/os/api/channels/${made0.id}`, { archived: true }); }
});

test("demo mode: made-up channels only, nothing of this OS's, and nothing is sent or saved", { skip: SKIP, timeout: 120_000 }, async () => {
  const real = (await api.get("/os/api/channels")).data;
  const count = (await feed("general")).posts.length, sentBefore = sent.length;
  const page = await open("?demo&crew=channel");
  try {
    await page.waitFor(`document.querySelector(".app.demo") && document.querySelector(".ch-row")`, "demo mode's channels");
    const names = (await rows(page)).map((r) => r.name);
    assert.ok(names.length >= 5, names.join(", "));
    assert.ok(!names.includes("Client News") && !names.includes("ops"), "none of this OS's own");
    assert.ok(!(await page.eval<string>(`document.body.innerText`)).includes("open house on Saturday"));
    await shots(page, "demo-catch-up");
    await page.click(row("general"), "the sample #general");
    await page.waitFor(`document.querySelector(".ch-name")?.textContent.trim() === "general" && document.querySelector(".ch-post")`, "a sample channel");
    await shots(page, "demo-channel");
    await page.fill(box$, "This goes nowhere");
    await page.click(`document.querySelector(".ch-composer .btn.primary")`, "Send");
    await page.waitFor(`/Demo mode/.test(document.querySelector(".toast")?.textContent ?? "")`, "the refusal");
    await sleep(300);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
  assert.equal(sent.length, sentBefore, "nothing went to an agent");
  assert.equal((await feed("general")).posts.length, count, "nothing was saved");
  assert.deepEqual((await api.get("/os/api/channels")).data.channels.map((c: any) => c.id), real.channels.map((c: any) => c.id));
});
