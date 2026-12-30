// Connected projects on screen (src/views/connected-projects.tsx), desktop 1440 and phone 390: two throwaway OSes. Robin's
// shares "Blue Anchor"; on the owner's, Projects → Connect Project takes the pasted OS connect code, opens the connected project
// (brief, where we left off, pinned links, build checks with their steps, shared files with a sealed preview, the tasks
// rail), adds a task that lands on Robin's OS, then shows Access Ended once Robin revokes the key, and Disconnect closes it.
// Nothing on screen shows the key, a path or a raw error, and nothing slides sideways. `npm test` runs it when Chrome is
// there; BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { makeConnectCode } from "../src/lib/connected-projects.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /bwp_|ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|[0-9a-f]{32}|Error:|HTTP \d{3}/;

let dist = "", chrome: Browser | null = null, robinBox: Box, bruceBox: Box, robinSrv: ChildProcess, bruceSrv: ChildProcess;
let robin: ReturnType<typeof client>, project = "";

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-connected-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  robinBox = await sandbox();
  const projects = join(robinBox.dir, "Projects"), ship = join(projects, "Blue Anchor");
  for (const folder of ["Shared/Inbox", "Docs"]) mkdirSync(join(ship, folder), { recursive: true });
  writeFileSync(join(ship, "project.json"), JSON.stringify({ name: "Blue Anchor", notes: "Ship the Blue Anchor landing page by Friday. Phones first." }));
  writeFileSync(join(ship, "Shared", "proof.html"), "<!doctype html><title>Proof</title><body style='font:16px system-ui;padding:20px'><h1>Landing proof</h1><p>Tap the button.</p><button>Book</button>");
  writeFileSync(join(ship, "Shared", "notes.txt"), "Plain notes.");
  writeFileSync(join(ship, "Docs", "Brief.md"), "# Brief\n");
  writeFileSync(join(ship, "Where we left off.md"), "# Where we left off: Blue Anchor\nUpdated Dec 5, 2026, 9:00 AM by Robin\n\n## Now\nWiring the landing page.\n\n## Next\n- Bruce reviews the proof on his phone\n");
  configure(robinBox, (c) => {
    c.instance = { product: "Blue Anchor OS", owner: "Robin", brand: "Blue Anchor", short: "OS", pronoun: "he" };
    c.projects = { roots: [{ path: projects, kind: "mine" }] };
  });
  bruceBox = await sandbox();
  [robinSrv, bruceSrv] = await Promise.all([start(robinBox), start(bruceBox, { BWOS_DIST: dist, BWOS_CONNECTED_TIMEOUT_MS: "1500" })]);
  robin = client(robinBox);
  project = (await robin.get("/os/api/projects")).data.projects.find((p: any) => p.name === "Blue Anchor").id;
  const base = `/os/api/projects/${project}`;
  await robin.put(base + "/share", { enabled: true, showNote: true, folders: ["Docs"] });
  await robin.post(base + "/links", { title: "Landing page proof", url: "https://example.test/proof", kind: "artifact", note: "Latest build." });
  await robin.post(base + "/tasks", { title: "Check the phone layout", priority: "high" });
  await robin.post(base + "/decisions", { title: "Use the dark header", rationale: "It reads better on phones." });
  await fetch(robinBox.base + "/os/api/agent/checks", {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ project, title: "Landing smoke test", build: "Build 3", items: [{ id: "load", title: "Page loads", mustPass: true }, { id: "form", title: "Form sends" }] }),
  });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  await Promise.all([robinSrv && stop(robinSrv).catch(() => {}), bruceSrv && stop(bruceSrv).catch(() => {})]);
  for (const box of [robinBox, bruceBox]) if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const dialog = `document.querySelector("dialog[open]")`;
const page$ = `document.querySelector(".cp-page")`;
const noCodeTalk = async (page: Page, where: string, ...keys: string[]) => {
  const text = await page.eval<string>(`document.body.innerText + " " + [...document.querySelectorAll("[title]")].map((e) => e.getAttribute("title")).join(" ")`);
  for (const key of keys) assert.ok(!text.includes(key), `${where}: the key isn't on screen`);
  assert.doesNotMatch(await page.eval<string>(`(${page$} ?? document.body).innerText`), CODE_TALK, `${where}: no paths, keys or raw errors on screen`);
};
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);

/** Pick from a menu: its ⋯ button, then the row that starts with `words`. */
const pick = async (page: Page, menu: string, words: string) => {
  await page.click(menu, "the ⋯ menu");
  const item = `[...document.querySelectorAll('.ctx-menu [role^="menuitem"]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
  await page.waitFor(item, words);
  await page.click(item, words);
};
const SIZES = [{ name: "desktop", size: { width: 1440, height: 900 }, mobile: false }, { name: "phone", size: { width: 390, height: 844 }, mobile: true }];
for (const { name, size, mobile } of SIZES) {
  test(`${name}: connect with a code, work on the project, see access end, disconnect`, { skip: SKIP }, async () => {
    const made = await robin.post(`/os/api/projects/${project}/bridge-keys`, { label: `Bruce ${name}`, role: "collaborator" });
    const key: string = made.data.key;
    const code = makeConnectCode({ url: robinBox.base, key, projectName: "Blue Anchor", ownerLabel: "Robin" });
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: bruceBox.base });
    try {
      // Projects → ⋯ → Connect project
      await page.goto(`${bruceBox.base}/?view=projects`);
      const more = `document.querySelector('.page-actions [aria-label="More"]')`;
      await page.waitFor(more, "the Projects page's ⋯ menu", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await pick(page, more, "Connect project");
      await page.waitFor(`${dialog}?.querySelector("textarea")`, "the connect dialog");
      assert.equal(await page.eval<boolean>(`!!${button("Connect", dialog)}?.disabled`), true, "nothing to connect yet");
      await page.fill(`${dialog}.querySelector("textarea")`, "bwos-project:v1:not-a-real-code");
      await page.waitFor(`${dialog}.querySelector(".cp-warn")`, "a bad code is called out");
      await page.fill(`${dialog}.querySelector("textarea")`, code);
      await page.waitFor(`${dialog}.querySelector(".cp-ok")?.textContent.includes("Code for Blue Anchor from Robin")`, "the code read");
      assert.equal(await page.eval<string>(`${dialog}.querySelector('input[inputmode="url"]').value`), robinBox.base, "the address filled in from the code");
      assert.equal(await page.eval<number>(`${dialog}.querySelectorAll('input[type="password"]').length`), 0, "no key field when the code carries it");
      await noSideways(page, "connect dialog");
      await shot(page, `${name}-1-connect`);
      await page.click(button("Connect", `${dialog}.querySelector(".pc-form-actions")`), "Connect");

      // the connected project
      await page.waitFor(`${page$}?.querySelector(".cp-brief")`, "the connected project", 15_000);
      const seen = await page.eval<any>(`({ title: ${page$}.querySelector(".page-title").textContent, whose: ${page$}.querySelector(".page-head > .page-sub").textContent, help: ${page$}.querySelector(".page-head .help").textContent,
        chips: [...${page$}.querySelectorAll(".page-chips .chip")].map((c) => c.textContent), viewOnly: !!${page$}.querySelector(".cp-view-only"),
        text: ${page$}.innerText, actions: [...${page$}.querySelectorAll(".pc-header-actions button")].map((b) => b.textContent.trim() || b.getAttribute("aria-label")) })`);
      assert.equal(seen.title, "Blue Anchor");
      // whose it is under the title, its address behind it; a mark only for something wrong, a line only for view only
      assert.equal(seen.whose, "Robin’s OS");
      assert.ok(seen.help.includes(new URL(robinBox.base).host), seen.help);
      assert.deepEqual(seen.chips, []);
      assert.equal(seen.viewOnly, false, "a collaborator can make changes");
      for (const words of ["Ship the Blue Anchor landing page by Friday", "Wiring the landing page", "Landing page proof", "Landing smoke test", "proof.html", "Brief.md"]) {
        assert.ok(seen.text.includes(words), `shows ${words}`);
      }
      assert.deepEqual(seen.actions, ["Ping", "More for Blue Anchor"]);
      const pageMenu = `${page$}.querySelector('.pc-header-actions [aria-haspopup="menu"]')`;
      await page.click(pageMenu, "the page's ⋯ menu");
      await page.waitFor(`document.querySelector(".ctx-menu")`, "the menu");
      assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('.ctx-menu [role="menuitem"]')].map((b) => b.querySelector(".ctx-label, span")?.textContent.trim() ?? b.textContent.trim()).map((w) => w.replace(/^Alerts.*/, "Alerts"))`),
        ["Project log", "Copy AI handoff", "Alerts", "Refresh", "Disconnect"]);
      await page.press("Escape");
      await page.waitFor(`!document.querySelector(".ctx-menu")`, "the menu closed");
      // Where we left off's Updated line: its last line, starting with its words
      assert.match(await page.eval<string>(`${page$}.querySelector(".lo-card .lo-meta").innerText.trim()`), /^Updated .* by /);
      await noCodeTalk(page, "connected project", key);
      await noSideways(page, "connected project");
      await shot(page, `${name}-2-project`);
      if (!mobile) {
        // a wide screen is used, not left half empty (on his ultrawide): the tasks beside the links and
        // files, then a column each; one column again when the window narrows, in the same order as on a phone
        const columns = () => page.eval<any>(`(() => {
          const pane = ${page$}.parentElement.getBoundingClientRect(), box = (el) => el.getBoundingClientRect();
          const parts = [...${page$}.querySelectorAll('section[aria-label="Project Tasks"], section[aria-label="Links"], section[aria-label="Shared Files"]')];
          return { names: parts.map((el) => el.getAttribute("aria-label")), count: new Set(parts.map((el) => Math.round(box(el).left))).size,
            empty: Math.round(pane.right - Math.max(...parts.map((el) => box(el).right))), pane: Math.round(pane.width),
            tops: new Set(parts.map((el) => Math.round(box(el.querySelector("h2")).top))).size,
            head: Math.round(Math.max(...parts.map((el) => box(el).right)) - box(${page$}.querySelector(".pc-header-actions")).right) };
        })()`);
        for (const [width, count] of [[1920, 2], [3440, 3]] as const) {
          await page.resize({ width, height: width === 3440 ? 1342 : 1080 });
          await page.settle();
          const wide = await columns();
          assert.deepEqual(wide.names, ["Project Tasks", "Links", "Shared Files"]);
          assert.equal(wide.count, count, `${width} wide: ${count} columns`);
          assert.ok(wide.empty <= wide.pane * 0.05, `${width} wide: ${wide.empty} of ${wide.pane} px empty at the right`);
          assert.ok(Math.abs(wide.head) <= 1, `${width} wide: Ping ends where the columns do (${wide.head} px off)`);
          if (count === 3) assert.equal(wide.tops, 1, "the columns' names are level");
          await noSideways(page, `connected project, ${width} wide`);
          await shot(page, `${name}-2-project-${width}`);
        }
        await page.resize(size);
        await page.settle();
        assert.equal((await columns()).count, 1, "one column again");
      }

      // a build check's steps
      await page.click(`${page$}.querySelector(".cp-check-head")`, "the build check");
      await page.waitFor(`${page$}.querySelector(".cp-steps")?.innerText.includes("Page loads")`, "the check's steps");
      assert.ok((await page.eval<string>(`${page$}.querySelector(".cp-steps").textContent`)).includes("Must pass"));

      // the shared page opens sealed off
      await page.click(`${page$}.querySelector('[aria-label="View proof.html"]')`, "View proof.html");
      await page.waitFor(`${dialog}?.querySelector("iframe")`, "the preview");
      const frame = await page.eval<any>(`(() => { const f = ${dialog}.querySelector("iframe"); return { sandbox: f.getAttribute("sandbox"), src: f.getAttribute("src") }; })()`);
      assert.equal(frame.sandbox, "allow-scripts allow-forms");
      assert.match(frame.src, /^\/os\/api\/connected-projects\/[^/]+\/file\?path=Shared%2Fproof\.html&inline=1$/);
      await shot(page, `${name}-3-preview`);
      await page.click(`${dialog}.querySelector('.modal-head [aria-label^="Close"]')`, "close the preview");
      await page.waitFor(`!${dialog}`, "the preview closed");

      // the tasks: add one, it lands on Robin's OS
      await page.waitFor(`document.querySelector(".pc-tasks")?.innerText.includes("Check the phone layout")`, "the tasks");
      if (!mobile) {
        // a half-typed task and an opened task stay when the window narrows and widens again
        const tasks$ = `document.querySelector(".pc-tasks")`, first = `${tasks$}.querySelector(".pc-task-open")`;
        await page.fill(`${tasks$}.querySelector('input[aria-label="New task"]')`, "Half-typed task");
        await page.click(first, "a task");
        await page.eval(`window.__tasks = ${tasks$}; true`);
        const kept = async (what: string) => assert.deepEqual(await page.eval(`({ same: window.__tasks === ${tasks$}, draft: ${tasks$}.querySelector('input[aria-label="New task"]').value, open: ${first}.getAttribute("aria-expanded") })`),
          { same: true, draft: "Half-typed task", open: "true" }, what);
        await page.resize({ width: 900, height: 900 });
        await page.settle();
        await kept("narrowed");
        await page.resize(size);
        await page.settle();
        await kept("widened again");
        await page.click(first, "close the task");
      }
      await page.fill(`document.querySelector('.pc-tasks input[aria-label="New task"]')`, `Review the proof (${name})`);
      await page.click(`document.querySelector('.pc-tasks [aria-label="Add task"]')`, "Add task");
      await page.waitFor(`document.querySelector(".pc-tasks")?.innerText.includes("Review the proof (${name})")`, "the new task, read back");
      const tasks = (await robin.get(`/os/api/projects/${project}/collab`)).data.tasks;
      assert.ok(tasks.some((t: any) => t.title === `Review the proof (${name})` && t.createdBy === `Bruce ${name}`), "on Robin's OS, under the key's name");
      await noSideways(page, "tasks");
      await shot(page, `${name}-4-tasks`);

      // Robin revokes the key: Access Ended, with Try again and Disconnect
      await robin.del(`/os/api/projects/${project}/bridge-keys/${made.data.record.id}`);
      await pick(page, pageMenu, "Refresh");
      await page.waitFor(`${page$}.querySelector(".cp-notice")?.innerText.includes("Access Ended")`, "access ended");
      const notice = await page.eval<any>(`({ text: ${page$}.querySelector(".cp-notice").innerText, buttons: [...${page$}.querySelectorAll(".cp-notice button")].map((b) => b.textContent.trim()),
        brief: !!${page$}.querySelector(".cp-brief"), title: ${page$}.querySelector(".cp-notice strong").textContent })`);
      assert.match(notice.text, /Ask the owner for a new key, or disconnect/);
      assert.deepEqual(notice.buttons, ["Try again", "Disconnect"]);
      assert.equal(notice.brief, false, "nothing of the project stays on screen");
      assert.equal(notice.title, "Access Ended");
      await noCodeTalk(page, "access ended", key);
      await noSideways(page, "access ended");
      await shot(page, `${name}-5-access-ended`);

      // Disconnect: the tab closes and the connection is gone
      await page.click(button("Disconnect", `${page$}.querySelector(".cp-notice")`), "Disconnect");
      // the OS's own question first (src/components/Dialog.tsx), not the browser's
      await page.waitFor(`document.querySelector(".dlg-confirm")?.textContent.includes("Disconnect Robin — Blue Anchor?")`, "asked first");
      await page.click(button("Disconnect", `document.querySelector(".dlg-confirm")`), "Disconnect (the question)");
      await page.waitFor(`!document.querySelector(".cp-page")`, "the tab closed");
      assert.deepEqual((await client(bruceBox).get("/os/api/connected-projects")).data.connections, []);
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally { await page.close(); }
  });
}

test("a project with a lot in it stays short: a long list shows its first rows and Show all (Bruce, 2026-12-29)", { skip: SKIP }, async () => {
  const base = `/os/api/projects/${project}`;
  // about what one of his own projects carries: 23 build checks, 20 links, 16 files
  for (let i = 1; i <= 22; i++) {
    const pushed = await fetch(robinBox.base + "/os/api/agent/checks", {
      method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ project, title: `Build check ${i}`, items: [{ id: "one", title: "Opens", mustPass: true }] }),
    });
    assert.ok(pushed.ok, `check ${i}: ${pushed.status}`);
  }
  const links = (await robin.get(`${base}/collab`)).data.links.length;
  for (let i = links + 1; i <= 20; i++) await robin.post(base + "/links", { title: `Link ${i}`, url: `https://example.test/${i}`, kind: "link" });
  for (let i = 1; i <= 13; i++) writeFileSync(join(robinBox.dir, "Projects", "Blue Anchor", "Shared", `Page ${i}.txt`), "A page.");
  const made = await robin.post(`${base}/bridge-keys`, { label: "Bruce long", role: "viewer" });
  const code = makeConnectCode({ url: robinBox.base, key: made.data.key, projectName: "Blue Anchor", ownerLabel: "Robin" });
  const connected = (await client(bruceBox).post("/os/api/connected-projects", { code })).data.connection;
  const page = await chrome!.newPage({ width: 3440, height: 1342 }, { mobile: false });
  await page.cookie({ name: "bwos", value: TOKEN, url: bruceBox.base });
  try {
    await page.goto(`${bruceBox.base}/?connected=${encodeURIComponent(connected.id)}`);
    const part = (label: string) => `${page$}?.querySelector('section[aria-label="${label}"]')`;
    await page.waitFor(part("Build Checks"), "the build checks", 20_000);
    const count = (label: string, row: string) => page.eval<number>(`${part(label)}.querySelectorAll(${JSON.stringify(row)}).length`);
    const lists = [["Build Checks", ".cp-check", 6, 23], ["Links", ".pc-link", 12, 20], ["Shared Files", ".pc-file-row", 12, 16]] as const;
    for (const [label, row, first, all] of lists) assert.equal(await count(label, row), first, `${label}: its first ${first} of ${all}`);
    await shot(page, "long-project-3440");
    for (const [label, row, , all] of lists) {
      const more = button(`Show all ${all}`, part(label).replace("?.", "."));
      await page.click(more, `${label}: Show all ${all}`);
      await page.settle();
      assert.equal(await count(label, row), all, `${label}: all ${all}`);
      assert.equal(await page.eval<boolean>(`!!${more}`), false, `${label}: nothing more to show`);
    }
    await noSideways(page, "a long project");
    assert.deepEqual(page.errors, [], "no errors in the page");
  } finally { await page.close(); }
});
