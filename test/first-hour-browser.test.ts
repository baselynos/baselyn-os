// A new owner's first hour, in a real browser (desktop 1440 and phone 390): an OS as the one-command setup leaves it
// (deploy/get: Liquid Glass, onboarding.start) with one agent, a project and two notes. Start Here opens the real things
// and stays away once hidden, the agent's own page has a way to talk, Search finds a project's task and a note, the
// project's dashboard shows its To Do, and an agent that has answered isn't called Working.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { fakeHermes } from "./fake-hermes-state.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, router: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>, nova: ReturnType<typeof fakeHermes>;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-first-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public"), dist, { recursive: true, force: false });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const home = join(box.dir, "home", ".hermes");
  nova = fakeHermes(home);
  nova.session("hello", "api_server", "First chat");
  nova.say("hello", "user", "Hi there");
  nova.say("hello", "assistant", "Hello! What are we working on?");
  router = createServer((req, res) => nova.handle(req, res));
  await new Promise<void>((r) => router.listen(0, "127.0.0.1", () => r()));
  const projects = join(box.dir, "Baselyn Projects");
  mkdirSync(join(projects, "Garden Shed"), { recursive: true });
  configure(box, (c) => {
    c.instance = { product: "Baselyn OS", owner: "Sam", pronoun: "they", nav: ["crew"] };
    c.onboarding = { auto: false, start: true };
    c.skin = join(REPO, "skins", "baselyn-liquid-glass");
    c.hermes = { api: `http://127.0.0.1:${(router.address() as { port: number }).port}`, profiles: [{ id: "default", name: "Nova" }] };
    c.projects = { roots: [{ path: projects, kind: "mine" }] };
  });
  srv = await start(box, { BWOS_DIST: dist, HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  api = client(box);
  const P = "/os/api/projects/garden-shed/tasks";
  for (const title of ["Order cedar boards", "Measure the doorway"]) assert.equal((await api.post(P, { title })).status, 200, title);
  assert.equal((await api.post("/os/api/jot", { text: "Cedar smells better than pine", kind: "note" })).status, 200);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  nova?.close();
  router?.closeAllConnections?.(); router?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => { if (SHOTS) { await page.settle(); await new Promise((r) => setTimeout(r, 500)); writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); } };
const text = (page: Page, sel = "body") => page.eval<string>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((el) => el.innerText).join("\\n")`);
const button = (words: string) => `[...document.querySelectorAll("button")].find((b) => b.offsetParent && b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const SIZES = [{ name: "desktop", size: { width: 1440, height: 900 }, mobile: false }, { name: "phone", size: { width: 390, height: 844 }, mobile: true }];
const open = async (path: string, { size, mobile }: (typeof SIZES)[number], scheme: "light" | "dark" = "light") => {
  const page = await chrome!.newPage(size, { mobile, scale: SHOTS ? 2 : 1 });
  await page.colorScheme(scheme);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init("try { localStorage.clear(); } catch {}"); // (the browser's own memory of the last test: its tabs and project)
  await page.goto(box.base + path);
  return page;
};

test("an agent that answered a moment ago is Available, not Working", { skip: SKIP, timeout: 60_000 }, async () => {
  const [agent] = ((await api.get("/os/api/fleet")).data as { value: { name: string; status: string }[] }).value;
  assert.deepEqual([agent.name, agent.status], ["Nova", "available"]);
});

test("find: a task and a note by their words, done tasks left out, nothing for one letter", { skip: SKIP, timeout: 60_000 }, async () => {
  const find = async (q: string) => (await api.get(`/os/api/find?q=${encodeURIComponent(q)}`)).data as { notes: { text: string }[]; tasks: { id: string; title: string; project: { name: string } }[] };
  const cedar = await find("CEDAR");
  assert.deepEqual(cedar.tasks.map((t) => [t.title, t.project.name]), [["Order cedar boards", "Garden Shed"]]);
  assert.deepEqual(cedar.notes.map((n) => n.text), ["Cedar smells better than pine"]);
  assert.deepEqual((await find("boards order")).tasks.map((t) => t.title), ["Order cedar boards"], "the words in any order");
  assert.deepEqual(await find("c"), { notes: [], tasks: [] });
  const [door] = (await find("doorway")).tasks;
  assert.equal((await api.patch(`/os/api/projects/garden-shed/tasks/${door.id}`, { status: "done" })).status, 200);
  assert.deepEqual((await find("doorway")).tasks, []);
  assert.equal((await fetch(`${box.base}/os/api/find?q=cedar`)).status, 403, "signed out");
});

for (const at of SIZES) {
  test(`${at.name}: the agent's page, Search and the project's dashboard lead somewhere`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await open("/?view=command", at);
    try {
      await page.waitFor(button("Say Hello to Nova"), "Start Here", 20_000);
      await shot(page, `${at.name}-start`);
      assert.ok(await page.eval<boolean>(`!!${button("Choose What You See")}`));
      assert.ok(await page.eval<boolean>(`!${button("Make Your First Project")}`), "there's a project already");
      assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, "no sideways scroll");
      await page.click(button("Say Hello to Nova"), "Say Hello");
      await page.waitFor(`document.querySelector(".composer-bar")`, "a chat box to write in");
      await shot(page, `${at.name}-hello`);

      // Search: the project's task and the note, and the task opens its project
      await page.eval(`dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, ctrlKey: true, bubbles: true }))`);
      await page.waitFor(`document.querySelector(".palette-field")`, "Search");
      await page.fill(`document.querySelector(".palette-field")`, "cedar", "Search");
      await page.waitFor(`document.querySelector(".palette-list")?.innerText.includes("Order cedar boards") && document.querySelector(".palette-list").innerText.includes("Cedar smells better")`, "the task and the note");
      await shot(page, `${at.name}-search`);
      await page.click(`[...document.querySelectorAll(".palette-list [role=option]")].find((o) => o.innerText.includes("Order cedar boards"))`, "the task");
      await page.waitFor(`document.body.innerText.includes("Garden Shed") && document.body.innerText.includes("Order cedar boards") && !document.querySelector(".palette")`, "its project");
      await shot(page, `${at.name}-project`);
    } finally { await page.close(); }
  });
}

test("the project's own dashboard shows its To Do, and the agent's page has a chat button", { skip: SKIP, timeout: 120_000 }, async () => {
  for (const scheme of ["light", "dark"] as const) {
    const page = await open("/?view=command", SIZES[0], scheme);
    try {
      await page.waitFor(button("Say Hello to Nova"), "Start Here", 20_000);
      if (scheme === "dark") await shot(page, "desktop-start-dark");
      // the picker in the title bar scopes the whole OS to the project
      await page.click(`document.querySelector(".pj-pick")`, "the project picker");
      await page.waitFor(`[...document.querySelectorAll(".pj-opt")].find((b) => b.textContent.includes("Garden Shed"))`, "the project in the picker");
      await page.click(`[...document.querySelectorAll(".pj-opt")].find((b) => b.textContent.includes("Garden Shed"))`, "Garden Shed");
      await page.waitFor(`/To Do · 1/i.test(document.body.innerText) && document.body.innerText.includes("Order cedar boards")`, "its To Do");
      await shot(page, `desktop-dashboard-${scheme}`);
    } finally { await page.close(); }
  }
});

test("hidden, Start Here stays away", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open("/?view=command", SIZES[0]);
  try {
    await page.waitFor(button("Say Hello to Nova"), "Start Here", 20_000);
    await page.click(button("Hide"), "Hide");
    await page.waitFor(`!${button("Say Hello to Nova")}`, "Start Here gone");
    const end = Date.now() + 5000;
    while (((await api.get("/os/api/onboarding")).data as { start: boolean }).start && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    await page.goto(box.base + "/?view=command");
    await page.waitFor(`document.querySelector(".search-trigger")`, "the OS");
    await new Promise((r) => setTimeout(r, 1500));
    assert.doesNotMatch(await text(page), /Say Hello to Nova/);
  } finally { await page.close(); }
});
