// Give to Agent and Poke on screen (src/views/task-give.tsx), desktop 1440 and phone 390: two throwaway OSes, each with an
// agent of its own. On Robin's: a task's pokes and Got It, Give to Scout, where it has got to, Open Chat, the next one in
// line and Take Back. On Sam's, in the project Robin shares: Poke Robin, and Give to Juno (Sam's own agent). `npm test`
// runs it when Chrome is there; BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes } from "./fake-hermes-state.ts";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /bwp_|ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|[0-9a-f]{32}|Error:|HTTP \d{3}|undefined|\bnull\b/;

type Os = { box: Box; srv: ChildProcess; api: ReturnType<typeof client>; hermes: Server; h: ReturnType<typeof fakeHermes>; sent: string[] };
let dist = "", chrome: Browser | null = null, robin: Os, sam: Os;

async function makeOs(owner: string, agent: string): Promise<Os> {
  const box = await sandbox(), home = join(box.dir, "hermes"), h = fakeHermes(home), sent: string[] = [];
  let made = 0;
  const hermes = createServer((req, res) => {
    const url = req.url ?? "";
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) { let raw = ""; req.on("data", (c) => (raw += c)); req.on("end", () => sent.push(JSON.parse(raw).input)); }
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) {
      const id = `made-${++made}`;
      h.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    h.handle(req, res);
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", r));
  const root = join(box.dir, "Projects");
  mkdirSync(root, { recursive: true });
  for (const name of owner === "Robin" ? ["Blue Anchor", "Paper Lantern"] : ["Side Work"]) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "project.json"), JSON.stringify({ name, kind: "mine", status: "active", notes: "Ship the landing page by Friday." }));
  }
  configure(box, (c) => {
    c.instance = { product: `${owner} OS`, owner, brand: owner, short: "OS", pronoun: "they" };
    c.projects = { roots: [{ path: root, kind: "mine" }] };
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as AddressInfo).port}`, profiles: [{ id: "default", name: agent }] };
  });
  const srv = await start(box, { BWOS_DIST: dist, BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  return { box, srv, api: client(box), hermes, h, sent };
}
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-give-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  [chrome, robin, sam] = await Promise.all([launch((found as { bin: string }).bin), makeOs("Robin", "Scout"), makeOs("Sam", "Juno")]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  for (const os of [robin, sam]) {
    if (!os) continue;
    await stop(os.srv).catch(() => {});
    for (const s of os.h.streams) s.destroy();
    os.hermes.closeAllConnections?.(); os.hermes.close(); os.h.close();
    rmSync(os.box.dir, { recursive: true, force: true });
  }
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const row = (title: string) => `[...document.querySelectorAll(".pc-task")].find((t) => t.querySelector(".pc-task-title")?.firstChild?.textContent.trim() === ${JSON.stringify(title)})`; // (a high one says so after it, for a screen reader)
const button = (words: string, inside: string) => `[...(${inside})?.querySelectorAll("button") ?? []].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const says = (title: string, words: string) => `(${row(title)})?.innerText.toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`; // (chips are drawn in capitals)
const look = (page: Page) => page.eval(`window.dispatchEvent(new Event("focus"))`);
const tidy = (page: Page) => page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
const until = async (good: () => boolean, what: string) => { for (const end = Date.now() + 10_000; !good();) { if (Date.now() > end) throw new Error("timed out: " + what); await new Promise((r) => setTimeout(r, 50)); } };

const SIZES = [
  { name: "desktop", size: { width: 1440, height: 900 }, mobile: false, project: "Blue Anchor" },
  { name: "phone", size: { width: 390, height: 844 }, mobile: true, project: "Paper Lantern" },
];
for (const { name, size, mobile, project } of SIZES) {
  test(`${name}: give a task, see who poked, poke from a shared project`, { skip: SKIP, timeout: 120_000 }, async () => {
    const id = (await robin.api.get("/os/api/projects")).data.projects.find((p: any) => p.name === project).id, base = `/os/api/projects/${id}`;
    const add = async (title: string, more: object = {}) => (await robin.api.post(base + "/tasks", { title, ...more })).data.id as string;
    await add("Check the links");
    await add("Write the harbor page", { note: "Two short sections, plain words.", priority: "high" });
    const menu = await add("Draft the menu");
    const key = (await robin.api.post(base + "/bridge-keys", { label: "Sam", role: "collaborator" })).data.key;
    const conn = (await sam.api.post("/os/api/connected-projects", { url: robin.box.base, key, label: project })).data.connection.id;
    await fetch(`${robin.box.base}/os/api/bridge/v1/tasks/${menu}/poke`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ app: "Quill", message: "I can have a first draft today." }) });
    const ran = robin.sent.length + sam.sent.length;
    const page = await chrome!.newPage(size, { mobile });
    if (mobile) await page.touchOnly();
    const clean = async (where: string) => {
      assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
      assert.doesNotMatch(await page.eval<string>(`document.querySelector(".pc-tasks").innerText`), CODE_TALK, `${where}: plain words only`);
      const short = await page.eval<string[]>(`[...document.querySelectorAll(".pc-give button, .pc-pokes button")].filter((b) => b.offsetParent && b.getBoundingClientRect().height < ${mobile ? 44 : 22}).map((b) => b.textContent + " " + b.getBoundingClientRect().height)`);
      assert.deepEqual(short, [], `${where}: every button is big enough to press`);
      const out = await page.eval<string[]>(`(() => { const r = document.querySelector(".pc-tasks").getBoundingClientRect(); return [...document.querySelectorAll(".pc-pokes, .pc-give *, .pc-pokes *, .pc-task-mark")].filter((e) => e.getBoundingClientRect().right > r.right + 1).map((e) => e.className || e.tagName); })()`);
      assert.deepEqual(out, [], `${where}: nothing runs out of the panel`);
    };
    const openTasks = async (os: Os, path: string) => {
      await page.cookie({ name: "bwos", value: TOKEN, url: os.box.base });
      await page.goto(os.box.base + path);
      await page.waitFor(row("Draft the menu"), "the tasks", 20_000);
      await tidy(page);
    };
    // a task's buttons are in the opened task: pressing its words opens it
    const openRow = async (title: string) => {
      const words = `(${row(title)})?.querySelector(".pc-task-open")`;
      if (await page.eval(`${words}?.getAttribute("aria-expanded") === "false"`)) await page.click(words, title);
      await page.waitFor(`${words}?.getAttribute("aria-expanded") === "true"`, `${title}, opened`);
    };
    // (the picture is of the tasks, scrolled to the one it's about)
    const picture = async (title: string, file: string) => { await page.eval(`(${row(title)}).scrollIntoView({ block: "center" })`); await shot(page, `${name}-${file}`); };
    const chats = async (act: string) => { await page.click(act, act); await tidy(page); };
    try {
      // Robin's own project: a poke waiting, and Give to Scout on every open task
      await openTasks(robin, `/?project=${id}`);
      await page.waitFor(says("Draft the menu", "Quill from Sam wants to do this"), "the poke");
      await page.waitFor(says("Draft the menu", "I can have a first draft today."), "its words");
      assert.equal(robin.sent.length + sam.sent.length, ran, "a poke starts nothing");
      assert.equal(await page.eval(`(${row("Draft the menu")}).querySelector(".pc-task-open").getAttribute("aria-expanded")`), "false", "a poke is in sight without opening the task");
      await openRow("Draft the menu");
      await page.waitFor(button("Give to Scout", row("Draft the menu")), "Give to Scout under the poke");
      await clean("a poke");
      await picture("Draft the menu", "1-poke");
      await chats(button("Got It", row("Draft the menu")));
      await page.waitFor(`!${says("Draft the menu", "wants to do this")}`, "the poke gone");

      const n = robin.sent.length;
      await openRow("Write the harbor page");
      await openRow("Check the links");
      await chats(button("Give to Scout", row("Write the harbor page")));
      await page.waitFor(says("Write the harbor page", "Scout is working on it"), "Scout at work");
      await until(() => robin.sent.length === n + 1 && robin.h.streams.size === 1, "the agent's run");
      await chats(button("Give to Scout", row("Check the links")));
      await page.waitFor(says("Check the links", "Up next for Scout"), "the next one in line");
      await look(page);
      await page.waitFor(button("Open Chat", row("Write the harbor page")), "Open Chat");
      await clean("at work");
      await picture("Write the harbor page", "2-working");
      await chats(button("Take Back", row("Check the links")));
      await page.waitFor(button("Give to Scout", row("Check the links")), "taken back");
      robin.h.send("approval.request", { request_id: "r1", description: "a command" });
      await new Promise((r) => setTimeout(r, 150));
      await look(page);
      await page.waitFor(says("Write the harbor page", "Scout needs your OK"), "an OK it waits on");
      robin.h.send("run.completed", {}, true);
      await new Promise((r) => setTimeout(r, 250));
      await look(page);
      await page.waitFor(says("Write the harbor page", "Scout answered"), "the answer");
      await tidy(page);
      await picture("Write the harbor page", "3-answered");
      await page.click(button("Open Chat", row("Write the harbor page")), "Open Chat");
      await page.waitFor(`location.search.includes("crew") || !!document.querySelector(".chat, .crew-chat, [class*=composer]")`, "the chat", 15_000);

      // Sam's OS, in the project Robin shares: a poke, or Sam's own agent. Never Robin's.
      await openTasks(sam, `/?connected=${conn}`);
      await openRow("Check the links");
      await openRow("Draft the menu");
      await page.waitFor(button("Poke Robin", row("Check the links")), "Poke Robin");
      assert.doesNotMatch(await page.eval<string>(`document.querySelector(".pc-tasks").innerText`), /Give to Scout/i, "Robin's agent isn't on offer here");
      await clean("a shared project");
      await chats(button("Poke Robin", row("Check the links")));
      await page.waitFor(says("Check the links", "Poked Robin"), "poked");
      assert.equal(await page.eval(`!!${button("Poke", row("Check the links"))}`), false, "not twice before it's seen");
      await chats(button("Give to Juno", row("Draft the menu")));
      await page.waitFor(says("Draft the menu", "Juno is working on it"), "Juno at work");
      await until(() => sam.h.streams.size === 1, "Juno's run");
      await clean("poked and given");
      await tidy(page);
      await picture("Check the links", "4-shared");
      sam.h.send("run.completed", {}, true);
      assert.equal(robin.sent.length, n + 1, "nothing of Sam's ran on Robin's OS");
    } catch (error) { await shot(page, `${name}-failed`).catch(() => {}); throw error; }
    finally { await page.close(); }
  });
}
