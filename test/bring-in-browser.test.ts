// "Bring someone in", Deliberate and Connect an AI in a real browser (src/views/bring-in.tsx, src/views/rooms.tsx,
// src/views/room-members.tsx, src/views/settings-connectors.tsx), on a throwaway OS with stand-ins only: a made-up Hermes
// with one agent (Alix, on Kira's OS), Claude and Codex played by test/fixtures/fake-room-cli.mjs, and a made-up
// OpenAI-style AI on this machine. At each size (a desktop, a 13-inch and an 11-inch iPad upright with a finger, a phone
// in light and dark): the chat's header has Bring someone in (44px tall for a finger), its dialog is a modal that Escape
// closes, a room started in Deliberate mode lands on its Plan card with each take folded under it (name, model, time),
// the page never scrolls sideways, and Settings → Connect an AI lists the AI with its key saved and never shown. Then, on a
// desktop: a save whose test can't run says so (and a new address asks for its own key), a project's Chats tab leads
// to the room and back to the chat, and switching rooms keeps each room's unsent words with it while a slow answer for
// the room left behind is dropped. Alix, a Hermes agent with tools here, reads the research AI's words only after Kira's
// OK: the room waits on a calm banner (Approve handoff to Alix), at every size, light and dark, and Skip goes on without it.
// The project note's snapshot starts unticked: left so, nobody gets it; ticked, each member gets it once.
// BWOS_SHOTS=<folder> keeps the pictures (the hand-over: /tmp/bwos-bring-in-proof). Skipped, saying why, without Chrome.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CLI = resolve(import.meta.dirname, "fixtures/fake-room-cli.mjs");
chmodSync(CLI, 0o755);
const HKEY = "hermes-default-" + "d".repeat(24);
const LINK_KEY = "sk-test-" + "L".repeat(30);
const t0 = Math.floor(Date.now() / 1000) - 3600;

const SOURCE = [
  { id: 11, role: "user", content: "Plan the shed roof before the rain next week.", timestamp: t0 },
  { id: 12, role: "assistant", content: "Metal panels at a 12 degree pitch, screwed to purlins every 24 inches. The frame is already up, so this is two days of work.", timestamp: t0 + 30 },
  { id: 13, role: "user", content: "And the gutters?", timestamp: t0 + 60 },
  { id: 14, role: "assistant", content: "Copper on the low side, one downspout into the rain barrel.", timestamp: t0 + 90 },
];
let dist = "", chrome: Browser | null = null, hermes: Server, linked: Server, box: Box, srv: ChildProcess, linkedBaseUrl = "";
const linkedAsked: string[] = []; // every prompt the research AI was sent
const NOTE_LINE = "The frame is up; the roof is next.";
const cliRuns = () => { const f = join(box.dir, "cli.log"); return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []; };
const count = (text: string, what: string) => text.split(what).length - 1;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-bring-in-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  hermes = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const url = new URL(req.url ?? "/", "http://x"), path = url.pathname.replace(/^\/p\/[^/]+/, "");
    res.writeHead(200, { "content-type": "application/json" });
    if (req.method === "GET" && path === "/api/sessions/src1/messages") return res.end(JSON.stringify({ data: SOURCE }));
    if (req.method === "GET" && path === "/api/sessions") return res.end(JSON.stringify({ data: [{ id: "src1", title: "Shed roof", source: "api_server", started_at: t0, last_activity_at: t0 + 90 }] }));
    if (req.method === "POST" && path === "/api/sessions") return res.end(JSON.stringify({ session: { id: `hs${Date.now()}${Math.random().toString(36).slice(2, 6)}` } }));
    if (req.method === "POST" && path === "/v1/chat/completions") {
      const content = String(JSON.parse(body).messages?.[0]?.content ?? "");
      const text = /you're the lead/.test(content)
        ? "**Plan: metal roof this week, gutters after.**\n\n1. **Alix:** order the panels and purlins today.\n2. **Kira:** pick the panel colour by Wednesday.\n3. **Claude's check:** load on the purlins before the first screw.\n\n**Open:** the copper's price; the research AI says to price it first."
        : "Noted. The frame can take the load.";
      return res.end(JSON.stringify({ model: "hermes-fake", choices: [{ message: { role: "assistant", content: text } }] }));
    }
    res.end("{}");
  });
  linked = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    res.writeHead(200, { "content-type": "application/json" });
    const asked = String(JSON.parse(body || "{}").messages?.at(-1)?.content ?? "");
    linkedAsked.push(asked);
    res.end(JSON.stringify({ model: "fake-linked-1", choices: [{ message: { role: "assistant", content: /single word OK/.test(asked) ? "OK" : "Price the copper first: it moved 18% this month. Metal panels are the right call for the pitch; I'd add a drip edge." } }] }));
  });
  const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as any).port)));
  const hp = await listen(hermes), lp = await listen(linked);
  linkedBaseUrl = `http://127.0.0.1:${lp}`;
  box = await sandbox();
  const root = join(box.dir, "Ventures"), shed = join(root, "Garden Shed");
  mkdirSync(shed, { recursive: true });
  writeFileSync(join(shed, "Where we left off.md"), `# Where we left off\nUpdated today by Alix\n\n## Now\n${NOTE_LINE}\n`);
  configure(box, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", brand: "Kira Works", pronoun: "she" };
    c.hermes = { api: `http://127.0.0.1:${hp}`, profiles: [{ id: "default", name: "Alix" }] };
    c.projects = { roots: [{ path: root, kind: "mine" }] };
  });
  srv = await start(box, { BWOS_DIST: dist, HERMES_KEY_DEFAULT: HKEY, BWOS_CLAUDE_BIN: CLI, BWOS_CODEX_BIN: CLI, FAKE_ROOM_LOG: join(box.dir, "cli.log") });
  const api = client(box);
  const made = await api.post("/os/api/connectors", { name: "Research AI", baseUrl: `http://127.0.0.1:${lp}/v1`, model: "fake-linked", key: LINK_KEY, allowLocal: true });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  await api.post(`/os/api/connectors/${made.data.id}/test`);
  await api.put("/os/api/comms/default/sessions/src1/project", { project: "garden-shed" });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  hermes?.close(); linked?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});
const opened = new Set<Page>();
afterEach(async () => { for (const p of opened) await p.close().catch(() => {}); opened.clear(); });

type Size = { name: string; width: number; height: number; touch: boolean; phone: boolean; theme: "dark" | "light" };
const SIZES: Size[] = [
  { name: "desktop-1440", width: 1440, height: 900, touch: false, phone: false, theme: "dark" },
  { name: "ipad-1024", width: 1024, height: 1366, touch: true, phone: false, theme: "dark" },
  { name: "ipad-834", width: 834, height: 1194, touch: true, phone: false, theme: "dark" },
  { name: "phone-390-light", width: 390, height: 844, touch: true, phone: true, theme: "light" },
  { name: "phone-390-dark", width: 390, height: 844, touch: true, phone: true, theme: "dark" },
];

async function open(size: Size, to: string) {
  const page = await chrome!.newPage({ width: size.width, height: size.height }, { mobile: size.phone });
  opened.add(page);
  if (size.touch) await page.touchOnly();
  if (size.touch && !size.phone) await page.smallIpadFit(false); // the natural layout (AGENTS.md: only a test of the fit leaves it on)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}${to}`);
  await page.eval(`document.documentElement.dataset.theme = ${JSON.stringify(size.theme)}`);
  return page;
}
const dismiss = (page: Page) => page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
// the app puts its own theme back whenever its settings are saved (src/App.tsx), so each picture and each contrast
// reading sets the size's theme again first
const theme = (page: Page, size: Size) => page.eval(`document.documentElement.dataset.theme = ${JSON.stringify(size.theme)}`);
async function shot(page: Page, size: Size, what: string) {
  if (!SHOTS) return;
  await dismiss(page);
  await theme(page, size);
  await page.settle();
  writeFileSync(join(SHOTS, `${size.name}-${what}.png`), await page.shot());
}
const noSideways = async (page: Page, where: string) => {
  const w = await page.eval<[number, number]>(`[document.documentElement.scrollWidth, innerWidth]`);
  assert.ok(w[0] <= w[1] + 1, `${where}: the page doesn't scroll sideways (${w[0]} > ${w[1]})`);
};
const tapOrClick = (page: Page, size: Size, el: string, what: string) => (size.touch ? page.tap(el, what) : page.mouse(el, what));
async function settled(id: string) {
  const api = client(box);
  for (let i = 0; i < 200; i++) {
    const r = (await api.get(`/os/api/rooms/${id}`)).data;
    if (!r.running) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  throw new Error("the room never finished");
}
// the handoff, measured: its words against what's really behind them (each background laid over the ones under
// it, the page's last), its buttons' height, and whether it's the calm amber callout (never the alert red)
const HANDOFF = `document.querySelector(".room-handoff")`;
const measureHandoff = (page: Page) => page.eval<{ head: string; text: string; buttons: string[]; heights: number[]; offCentre: number[]; worst: { what: string; ratio: number }; calm: boolean; red: boolean }>(`(() => {
  const parse = (c) => { const m = String(c).match(/rgba?\\(([^)]+)\\)/); if (!m) return [0, 0, 0, 0]; const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1]; };
  const over = (top, under) => { const a = top[3] + under[3] * (1 - top[3]); if (!a) return [0, 0, 0, 0]; return [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat([a]); };
  const behind = (el) => { let c = [0, 0, 0, 0]; for (let e = el; e; e = e.parentElement) { c = over(c, parse(getComputedStyle(e).backgroundColor)); if (c[3] >= 0.999) return c; } return over(c, [255, 255, 255, 1]); };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (el) => { const bg = behind(el), fg = over(parse(getComputedStyle(el).color), bg); const a = lum(fg), b = lum(bg); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
  const b = ${HANDOFF}, btns = [...b.querySelectorAll(".room-handoff-btn")];
  const parts = [["the heading", b.querySelector(".room-handoff-head")], ["the words", b.querySelector(".room-handoff-text")], ...btns.map((x) => [x.textContent.trim(), x])];
  const worst = parts.map(([what, el]) => ({ what, ratio: Math.round(ratio(el) * 100) / 100 })).sort((x, y) => x.ratio - y.ratio)[0];
  const st = getComputedStyle(b), bg = parse(st.backgroundColor);
  // how far each answer's words sit from its middle (a phone stretches both buttons across the row)
  const offCentre = btns.map((x) => { const r = x.getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(x); const t = rg.getBoundingClientRect(); return Math.round(Math.abs((t.left + t.right) / 2 - (r.left + r.right) / 2)); });
  return { head: b.querySelector(".room-handoff-head").textContent, text: b.querySelector(".room-handoff-text").textContent, buttons: btns.map((x) => x.textContent.trim()), heights: btns.map((x) => x.getBoundingClientRect().height), offCentre, worst,
    calm: bg[3] > 0, red: bg[0] > bg[1] + 40 && bg[0] > bg[2] + 40 && bg[1] < 120 };
})()`);
async function checkHandoff(page: Page, size: Size, go: string) {
  await theme(page, size);
  assert.equal(await page.eval(`document.documentElement.dataset.theme`), size.theme);
  const h = await measureHandoff(page);
  assert.equal(h.head, "Approve handoff to Alix");
  assert.match(h.text, /^Research AI replied from outside this OS\. Alix has tools on this computer, so Alix reads (that reply|those replies) only with your OK\./);
  assert.deepEqual(h.buttons, [go, "Skip"]);
  assert.ok(h.heights.every((x) => x >= 44), `both answers are 44px tall (${h.heights})`);
  assert.ok(h.offCentre.every((x) => x <= 2), `both answers' words are centred in their buttons (${size.name}: ${h.offCentre}px off)`);
  assert.ok(h.worst.ratio >= 4.5, `every word on it reads at 4.5:1 or better (${size.theme}: ${h.worst.what} ${h.worst.ratio}:1)`);
  assert.ok(h.calm && !h.red, "the calm amber callout, not alert red");
}

for (const size of SIZES) {
  const BTN = `document.querySelector('.chat-top [aria-label="More for this chat"]')`; // the chat's ⋯ menu, and its line
  const ITEM = `[...document.querySelectorAll(".ctx-item")].find((b) => /^Bring someone in/.test(b.textContent.trim()))`;
  const bringIn = async (page: Page) => {
    await tapOrClick(page, size, BTN, "the chat's menu");
    await page.waitFor(ITEM, "Bring someone in, in the menu");
    if (size.touch) { const h = await page.eval<number>(`${ITEM}.getBoundingClientRect().height`); assert.ok(h >= 36, `a finger's size (${h})`); }
    await tapOrClick(page, size, ITEM, "Bring someone in");
  };
  const DLG = `document.querySelector("dialog.bring-in")`;
  async function openChat() {
    const page = await open(size, "/?crew=chat&profile=default&session=src1");
    await page.waitFor(BTN, "the chat's menu in its header", 20_000);
    await page.waitFor(`document.querySelectorAll(".crew-turn").length >= 2`, "the chat's messages", 20_000);
    // the header fills in as the chat's details and its project arrive, and each one moves the button: a tap measured
    // before the last of them landed beside it (seen on the iPad and the phone), so wait for all of them, then for it to hold
    await page.waitFor(`/Garden Shed/.test(document.querySelector(".chat-top .lo-open")?.textContent ?? "") && /Alix/.test(document.querySelector(".chat-top .tool-sub")?.textContent ?? "")`, "the chat header's project and agent", 20_000);
    await page.waitFor(`(() => { const r = ${BTN}.getBoundingClientRect(), at = [r.left, r.top, r.width].join(), w = window.__bibWas;
      if (!w || w.at !== at) { window.__bibWas = { at, since: Date.now() }; return false; } return Date.now() - w.since >= 300; })()`, "the menu holding still for 300 ms");
    await dismiss(page);
    const btn = await page.eval<{ h: number; visible: boolean }>(`(() => { const b = ${BTN}; b.scrollIntoView({ block: "nearest" }); const r = b.getBoundingClientRect(); return { h: r.height, visible: r.width > 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight }; })()`);
    assert.ok(btn.visible, "on screen");
    if (size.touch) assert.ok(btn.h >= (size.phone ? 44 : 36), `a finger's size (${btn.h})`);
    await noSideways(page, "the chat");
    return page;
  }

  test(`${size.name}: Bring someone in opens a modal, Escape returns focus and the same page reopens it`, { skip: SKIP }, async () => {
    const page = await openChat();
    await bringIn(page);
    await page.waitFor(DLG, "the dialog");
    assert.equal(await page.eval(`${DLG}.matches(":modal")`), true, "the OS's Dialog, opened as a modal");
    assert.ok(await page.eval<boolean>(`${DLG}.contains(document.activeElement)`), "focus starts inside");
    await page.press("Escape");
    await page.waitFor(`!${DLG}`, "Escape closes it");
    assert.ok(await page.eval<boolean>(`document.activeElement === ${BTN}`), "and focus goes back to the menu's button");
    await page.front(); // Headless Chrome can hide the tab after Escape.
    await bringIn(page);
    await page.waitFor(`${DLG}?.matches(":modal") && ${DLG}.contains(document.activeElement)`, "the same page reopens the modal with focus inside");
  });

  test(`${size.name}: Bring someone in → Deliberate → the Plan card with the takes folded under it`, { skip: SKIP }, async () => {
    const page = await openChat();
    await shot(page, size, "1-chat-header");
    await bringIn(page);
    await page.waitFor(DLG, "the dialog");
    const card = (name: string) => `[...document.querySelectorAll(".bring-in .room-pick-line")].find((b) => b.textContent.includes(${JSON.stringify(name)}))`;
    await page.waitFor(card("Research AI"), "the connected AI among the members");
    assert.equal(await page.eval(`${card("Alix")}.getAttribute("aria-pressed")`), "true", "the chat's own agent is in");
    assert.match(await page.eval<string>(`${card("Alix")}.textContent`), /In this chat/);
    // The note arrives separately and recenters the desktop dialog. Let it land before aiming at a member.
    await page.waitFor(`document.querySelector(".bring-in-note input")`, "Include a snapshot of the project note");
    await page.settle();
    await tapOrClick(page, size, card("Claude"), "Claude");
    await page.waitFor(`document.querySelector(".bring-in .room-pick-card.on .room-model-pick")`, "Claude's model menus once it's picked");
    await tapOrClick(page, size, card("Research AI"), "Research AI");
    await tapOrClick(page, size, `[...document.querySelectorAll('.bring-in [role="radio"]')].find((b) => /Deliberate/.test(b.textContent))`, "Deliberate");
    await page.fill(`document.querySelector(".bring-in-text")`, "Metal or shingles, and what first?");
    // the chat is a project's with a note: offered as a snapshot, never ticked to start with (an AI outside this OS is
    // among the members: what the note says goes to it only when Kira ticks it)
    assert.equal(await page.eval(`document.querySelector(".bring-in-note input").checked`), false, "unticked to start with");
    if (size.touch) {
      const small = await page.eval<string[]>(`[...document.querySelectorAll(".bring-in .room-pick-line, .bring-in .bring-in-act, .bring-in .room-model-pick .select, .bring-in .bring-in-field .select")].filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim().slice(0, 30))`);
      assert.deepEqual(small, [], "every choice in the dialog is 44px tall for a finger, the model menus too");
    }
    if (size.phone) {
      const act = await page.eval<{ gap: number }>(`(() => { const b = [...document.querySelectorAll(".bring-in-act")].find((x) => /Start/.test(x.textContent)); const r = b.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(b); const w = range.getBoundingClientRect(); return { gap: Math.abs((w.left - r.left) - (r.right - w.right)) }; })()`);
      assert.ok(act.gap <= 2, `Start and deliberate is centred in its button (${act.gap})`);
    }
    await noSideways(page, "the dialog");
    await shot(page, size, "2-bring-in-dialog");
    // the desktop ticks it: each member gets the note once; everywhere else it's left as it starts, and nobody gets it
    const withNote = size.name === "desktop-1440";
    if (withNote) {
      await page.click(`document.querySelector(".bring-in-note input")`, "Include a snapshot of the project note");
      assert.equal(await page.eval(`document.querySelector(".bring-in-note input").checked`), true);
    }
    const api = client(box);
    const had = new Set((await api.get("/os/api/rooms")).data.rooms.map((r: any) => r.id)), runs = cliRuns().length, asked = linkedAsked.length;

    await tapOrClick(page, size, `[...document.querySelectorAll(".bring-in-act")].find((b) => /Start/.test(b.textContent))`, "Start and deliberate");
    await page.waitFor(`document.querySelector(".room-origin")`, "the new room, with where it came from", 20_000);
    assert.match(await page.eval<string>(`document.querySelector(".room-origin").textContent`), /From your chat with Alix/);
    assert.match(await page.eval<string>(`document.querySelector(".room-origin").title`), /“Shed roof”/);
    // Alix writes the plan, and would read the research AI's take: the room waits on Kira's OK, calmly
    await page.waitFor(HANDOFF, "Approve handoff to Alix", 20_000);
    const id = (await api.get("/os/api/rooms")).data.rooms.find((r: any) => !had.has(r.id)).id;
    const held = await settled(id);
    assert.equal(held.pending?.kind, "deliberate-plan");
    assert.equal(await page.eval(`document.querySelector(".room-needs")`), null, "the banner stands alone, no second waiting line");
    await checkHandoff(page, size, "Let Alix write the plan");
    await page.eval(`${HANDOFF}.scrollIntoView({ block: "center" })`);
    await noSideways(page, "the handoff banner");
    await shot(page, size, "2b-handoff");
    await tapOrClick(page, size, `${HANDOFF}.querySelector(".btn.primary")`, "Let Alix write the plan");
    await page.waitFor(`document.querySelector(".room-delib.done")`, "the Plan card", 20_000);
    assert.equal(await page.eval(HANDOFF), null, "the banner goes once it's answered");
    // the note: as ticked, each member got it once; unticked, nobody did
    const room = await settled(id);
    const brought = room.messages.find((m: any) => m.kind === "system" && /^Brought in from/.test(m.text)).text;
    if (withNote) assert.match(brought, /with a snapshot of Garden Shed's running note/); else assert.doesNotMatch(brought, /snapshot/);
    const sent = [...cliRuns().slice(runs).filter((x) => x.cli === "claude" && x.args.includes("-p")).map((x) => String(x.stdin)), ...linkedAsked.slice(asked)];
    assert.equal(sent.length, 2, "Claude's take and the research AI's");
    for (const t of sent) assert.equal(count(t, NOTE_LINE), withNote ? 1 : 0, withNote ? "the note, once" : "no note");
    const plan = await page.eval<{ label: string; by: string; takes: { name: string; model: string; ms: string }[]; open: number }>(`(() => {
      const c = document.querySelector(".room-delib.done");
      return { label: c.querySelector(".room-delib-head .label").textContent, by: c.querySelector(".room-delib-head .dim").textContent,
        takes: [...c.querySelectorAll("details.room-take")].map((d) => ({ name: d.querySelector("summary b").textContent, model: d.querySelector("summary .room-badge")?.textContent ?? "", ms: d.querySelector("summary b").title })),
        open: c.querySelectorAll("details.room-take[open]").length };
    })()`);
    assert.equal(plan.label, "Plan");
    assert.match(plan.by, /2 takes · written by Alix/);
    assert.deepEqual(plan.takes.map((t) => t.name), ["Claude", "Research AI"]);
    assert.ok(plan.takes.every((t) => t.model && /^Took .*(\d+ s|min)/.test(t.ms)), `each take shows its model and time: ${JSON.stringify(plan.takes)}`);
    assert.equal(plan.open, 0, "the takes start folded");
    assert.match(await page.eval<string>(`document.querySelector(".room-needs").textContent`), /The plan is ready for you/);
    assert.ok(await page.eval<boolean>(`document.querySelector(".room-needs").classList.contains("plan")`), "a calm plan banner, not the alert one");
    // who's in it, behind the faces: the lead's own button says so, and each is a finger's size
    await tapOrClick(page, size, `document.querySelector(".room-faces")`, "who's in the room");
    await page.waitFor(`document.querySelectorAll(".room-people .room-person").length === 3`, "the three members");
    if (size.touch) {
      const small = await page.eval<string[]>(`[...document.querySelectorAll(".room-people .btn, .room-people .icon-btn, .room-people .room-add")].filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim() || b.getAttribute("aria-label"))`);
      assert.deepEqual(small, [], "Make lead, each Remove and Add are 44px for a finger");
    }
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll(".room-lead-btn")].map((b) => b.textContent)`), ["Lead", "Make lead", "Make lead"], "plain words, the lead's own says Lead");
    await noSideways(page, "who's in the room");
    await page.press("Escape");
    await page.waitFor(`!document.querySelector(".room-people")`, "Escape closes it");
    const head = await page.eval<{ title: [number, number]; menu: [number, number] }>(`(() => { const t = document.querySelector(".room-top .room-name").getBoundingClientRect(), a = document.querySelector(".room-top .room-menu").getBoundingClientRect(); return { title: [t.top, t.bottom], menu: [a.top, a.bottom] }; })()`);
    assert.ok(head.menu[0] < head.title[1] && head.menu[1] > head.title[0], `the room's menu sits on the name's row (${JSON.stringify(head)})`);
    assert.equal(await page.eval(`document.querySelector(".room-delib-toggle").getAttribute("aria-pressed")`), "true", "a deliberating room's composer starts on Deliberate");
    await noSideways(page, "the room");
    await page.eval(`document.querySelector(".room-delib.done").scrollIntoView({ block: "start" })`);
    await shot(page, size, "3-plan-card");
    await tapOrClick(page, size, `document.querySelector(".room-delib.done details.room-take summary")`, "the first take");
    await page.waitFor(`document.querySelector(".room-delib.done details.room-take[open] .room-take-body")`, "the take unfolded");
    await page.eval(`document.querySelector(".room-delib.done details.room-take[open]").scrollIntoView({ block: "center" })`);
    await noSideways(page, "a take unfolded");
    await shot(page, size, "4-take-open");
    assert.deepEqual(page.errors, [], "no errors in the page");
  });
}

for (const size of [SIZES[0], SIZES[2], SIZES[3]]) {
  test(`${size.name}: Settings → Connect an AI lists the AI, its key saved and never shown`, { skip: SKIP }, async () => {
    const page = await open(size, "/?view=settings&section=connectors");
    await page.waitFor(`document.querySelector(".conn-card")`, "the connected AI's row", 20_000);
    const card = await page.eval<string>(`document.querySelector(".conn-card").textContent`);
    assert.match(card, /Research AI/); assert.match(card, /key saved/); assert.match(card, /your network/); assert.match(card, /Answered (\d+[smh] ago|just now)/);
    assert.match(await page.eval<string>(`document.querySelector(".conn-card .set-mark").title`), /Connected\. fake-linked answered in \d+\.\d\u00a0s\./, "how it went, on the word");
    assert.match(await page.eval<string>(`document.querySelector(".conn-set .set-say").textContent`), /is sent what's said in the rooms you add it to, and never sees your files/, "what goes out stays on screen");
    assert.ok(!(await page.eval<string>(`document.body.innerHTML`)).includes(LINK_KEY), "the key is nowhere in the page");
    if (size.touch) assert.ok((await page.eval<number[]>(`[...document.querySelectorAll(".conn-card .set-ctl button")].map((b) => b.getBoundingClientRect().height)`)).every((h) => h >= 44), "its buttons are 44px for a finger");
    await noSideways(page, "Connect an AI");
    await shot(page, size, "5-connect-an-ai");
    await tapOrClick(page, size, `document.querySelector(".conn-add")`, "Connect an AI");
    await page.waitFor(`document.querySelector(".conn-form")`, "the form");
    if (size.touch) assert.ok((await page.eval<number[]>(`[...document.querySelectorAll(".conn-preset")].map((b) => b.getBoundingClientRect().height)`)).every((h) => h >= 44), "Start from's choices are 44px for a finger");
    await tapOrClick(page, size, `[...document.querySelectorAll(".conn-preset")].find((b) => /OpenRouter/.test(b.textContent))`, "OpenRouter");
    assert.equal(await page.eval(`document.querySelector('.conn-form input[inputmode="url"]').value`), "https://openrouter.ai/api/v1");
    assert.equal(await page.eval(`document.querySelector('.conn-form input[type="password"]').type`), "password", "the key is typed hidden");
    const form = await page.eval<{ narrow: number[]; spill: boolean }>(`(() => { const f = document.querySelector(".conn-form");
      return { narrow: [...f.querySelectorAll(".conn-field .input")].map((i) => i.getBoundingClientRect().width).filter((w) => w < 200), spill: f.scrollWidth > f.clientWidth + 1 }; })()`);
    assert.deepEqual(form, { narrow: [], spill: false }, "every field is a usable width, and nothing spills out of the form");
    await noSideways(page, "the form");
    await shot(page, size, "6-connect-form");
    assert.deepEqual(page.errors, [], "no errors in the page");
  });
}

const DESK = SIZES[0];
const toastText = (page: Page) => page.eval<string>(`document.querySelector(".toast")?.textContent ?? ""`);

test(`${DESK.name}: a save whose test can't run says so, and a new address asks for its own key first`, { skip: SKIP }, async () => {
  const api = client(box);
  const spare = (await api.post("/os/api/connectors", { name: "Spare", baseUrl: `${linkedBaseUrl}/v1`, model: "fake-linked", key: "Kira-spare-key-0123456789", allowLocal: true })).data;
  try {
    const page = await open(DESK, "/?view=settings&section=connectors");
    const card = `[...document.querySelectorAll(".conn-card")].find((c) => c.textContent.includes("Spare"))`;
    await page.waitFor(card, "Spare's card", 20_000);
    // the test call itself fails (the OS couldn't run it): the save still says what happened, and how to try again
    await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => /\\/os\\/api\\/connectors\\/[^/]+\\/test$/.test(String(u)) ? Promise.resolve(new Response(JSON.stringify({ error: "The test couldn't start." }), { status: 503, headers: { "content-type": "application/json" } })) : f(u, o); })()`);
    const edit = async () => {
      await page.click(`${card}.querySelector(".conn-more")`, "Spare's menu");
      await page.waitFor(`document.querySelector(".ctx-menu .ctx-item")`, "the menu");
      await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim() === "Edit")`, "Edit Spare");
    };
    await edit();
    await page.waitFor(`document.querySelector(".conn-form")`, "the form");
    await page.fill(`document.querySelectorAll(".conn-form .conn-field input")[1]`, "fake-linked-2");
    const SAVE = `[...document.querySelectorAll("dialog[open] .conn-btn")].find((b) => /test/.test(b.textContent))`;
    await page.click(SAVE, "Save and test");
    await page.waitFor(`/couldn't run/.test(document.querySelector(".toast")?.textContent ?? "")`, "a toast about the test", 10_000);
    assert.match(await toastText(page), /^Spare is saved, but the test couldn't run: The test couldn't start\. Press Test connection to try again\./);

    // another site: the saved key won't go there, so Save waits for its key or "needs no key"
    await edit();
    await page.waitFor(`document.querySelector(".conn-form")`, "the form again");
    await page.fill(`document.querySelector('.conn-form input[inputmode="url"]')`, `http://127.0.0.1:1/v1`);
    await page.waitFor(`document.querySelector(".conn-moved")`, "the new-site notice");
    assert.equal(await page.eval(`${SAVE}.disabled`), true, "no saving yet");
    await page.click(`[...document.querySelectorAll(".conn-form .conn-check")].find((l) => /needs no key/.test(l.textContent)).querySelector("input")`, "This AI needs no key");
    assert.equal(await page.eval(`${SAVE}.disabled`), false, "an explicit no-key choice lets it save");
    await page.click(`[...document.querySelectorAll("dialog[open] .conn-btn")].find((b) => /Cancel/.test(b.textContent))`, "Cancel");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { await api.del(`/os/api/connectors/${spare.id}`); }
});

test(`${DESK.name}: a project's Chats tab lists the room brought in from its chat, and the room leads back to the chat`, { skip: SKIP }, async () => {
  const page = await open(DESK, "/?view=projects");
  const CARD = `[...document.querySelectorAll(".pj-card")].find((c) => /Garden Shed/.test(c.textContent))`;
  await page.waitFor(CARD, "Garden Shed in Projects", 20_000);
  await page.click(CARD, "Garden Shed");
  const TAB = `[...document.querySelectorAll('[role="tab"]')].find((b) => /^Chats/.test(b.textContent))`;
  await page.waitFor(TAB, "the Chats tab", 20_000);
  await page.click(TAB, "Chats");
  await page.waitFor(`document.querySelector(".pj-room")`, "the room from its chat", 20_000);
  assert.match(await page.eval<string>(`document.querySelector(".pj-room").textContent`), /Shed roof/);
  await page.click(`document.querySelector(".pj-room")`, "the room");
  await page.waitFor(`document.querySelector(".room-origin")`, "the room, with where it came from", 20_000);
  await page.click(`document.querySelector(".room-origin")`, "From your chat with Alix");
  await page.waitFor(`document.querySelector('.chat-top [aria-label="More for this chat"]')`, "back in the chat", 20_000);
  assert.deepEqual(page.errors, [], "no errors in the page");
});

test(`${DESK.name}: switching rooms keeps each room's unsent words with it, and a slow answer for the room left behind is dropped`, { skip: SKIP }, async () => {
  const api = client(box);
  const a = (await api.post("/os/api/rooms", { name: "Room Alpha", members: ["claude", "codex"] })).data;
  const b = (await api.post("/os/api/rooms", { name: "Room Beta", members: ["claude", "codex"] })).data;
  try {
    const page = await open(DESK, "/?crew=chat");
    const ROW = (n: string) => `[...document.querySelectorAll(".row")].find((r) => r.textContent.includes(${JSON.stringify(n)}))`;
    const NAME = `document.querySelector(".room-name")?.textContent`;
    const BOX = `document.querySelector(".room-composer textarea")`;
    await page.waitFor(ROW("Room Alpha"), "Room Alpha in the side panel", 20_000);
    await page.click(ROW("Room Alpha"), "Room Alpha");
    await page.waitFor(`${NAME} === "Room Alpha"`, "Room Alpha open");
    await page.fill(BOX, "DRAFT-A for alpha");
    await page.click(ROW("Room Beta"), "Room Beta");
    await page.waitFor(`${NAME} === "Room Beta"`, "Room Beta open");
    assert.equal(await page.eval(`${BOX}.value`), "", "Alpha's words didn't follow into Beta");
    // Alpha's next answer is slow: open it and leave at once; when it comes back, Beta is still what's shown
    await page.eval(`(() => { const f = window.fetch; window.fetch = async (u, o) => { if (String(u).endsWith(${JSON.stringify(`/os/api/rooms/${a.id}`)}) && !(o && o.method && o.method !== "GET")) await new Promise((r) => setTimeout(r, 2500)); return f(u, o); }; })()`);
    await page.click(ROW("Room Alpha"), "Room Alpha (slow)");
    await page.click(ROW("Room Beta"), "Room Beta again");
    await page.waitFor(`${NAME} === "Room Beta"`, "Room Beta again");
    await new Promise((r) => setTimeout(r, 3000));
    assert.equal(await page.eval(`${NAME}`), "Room Beta", "the slow answer for Alpha didn't take Beta's place");
    assert.equal(await page.eval(`${BOX}.value`), "");
    await page.click(ROW("Room Alpha"), "back to Room Alpha");
    await page.waitFor(`${NAME} === "Room Alpha"`, "Room Alpha", 10_000);
    assert.equal(await page.eval(`${BOX}.value`), "DRAFT-A for alpha", "Alpha's unsent words are still there");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { for (const r of [a, b]) await api.del(`/os/api/rooms/${r.id}`); }
});

// the banner in the light theme on a desktop (the main flow has it dark there, and light and dark on a phone), and Skip:
// the room goes on without Alix's turn, says so, and nothing was sent to Alix
test("desktop-1440-light: Approve handoff to Alix in a plain chat, and Skip goes on without Alix's reply", { skip: SKIP }, async () => {
  const size: Size = { ...DESK, name: "desktop-1440-light", theme: "light" };
  const api = client(box);
  const conn = (await api.get("/os/api/connectors")).data.connectors.find((c: any) => c.name === "Research AI");
  const room = (await api.post("/os/api/rooms", { name: "Copper prices", members: ["default", `connector:${conn.id}`] })).data;
  try {
    await api.post(`/os/api/rooms/${room.id}/messages`, { text: "@ResearchAI what does copper cost now?" });
    await settled(room.id);
    await api.post(`/os/api/rooms/${room.id}/messages`, { text: "@Alix is that worth it for the gutters?" });
    const held = await settled(room.id);
    assert.equal(held.pending?.kind, "chat-reply");
    const page = await open(size, "/?crew=chat");
    const ROW = `[...document.querySelectorAll(".row")].find((r) => r.textContent.includes("Copper prices"))`;
    await page.waitFor(ROW, "the room in the side panel", 20_000);
    await page.click(ROW, "Copper prices");
    await page.waitFor(HANDOFF, "Approve handoff to Alix", 20_000);
    await checkHandoff(page, size, "Let Alix reply");
    await noSideways(page, "the handoff banner");
    await shot(page, size, "2b-handoff");
    await page.click(`[...${HANDOFF}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Skip")`, "Skip");
    await page.waitFor(`!${HANDOFF} && [...document.querySelectorAll(".room-sys")].some((x) => x.textContent === "Kira skipped Alix's reply, so Alix didn't read it.")`, "the room goes on, and says so", 20_000);
    const r = await settled(room.id);
    assert.equal(r.pending, null);
    assert.ok(!r.messages.some((m: any) => m.from === "default" && m.kind === "message"), "Alix said nothing: nothing was sent to Alix");
    await shot(page, size, "2c-handoff-skipped");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { await api.del(`/os/api/rooms/${room.id}`); }
});
