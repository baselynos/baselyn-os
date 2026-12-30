// Who added it, the project's repo and the GitHub invite, on screen (desktop 1440 and phone 390). One throwaway OS with
// a stand-in gh (test/fixtures/fake-gh.mjs), signed in: the project page names its repo; each pinned link, task and
// decision has a closed "Added by …" line that opens to the person, how it came in, the AI, and the model and reasoning
// level as reported, the reported part marked "says:"; with the GitHub repo invites switch on, Share → Agent Bridge Keys
// offers "Also invite them to the project's private repo", off by default, sends the invite with the key (to the repo by
// its number), asks before changing access GitHub already gives, and revoking offers "Also remove them from the repo";
// with the switch off, the Share window only links GitHub's own page. The share page (no script) names the person only. What's typed in a link's form
// or a task's edit is kept, hidden, while its row is folded (a task moved to Done and a slow Save too); Finance's part of
// the client portal is the other way round: folded, or with Finance locked, none of it is on the page. Nothing on screen shows a key, a path or a raw error, and nothing slides sideways.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /bwp_|ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|[0-9a-f]{32}|Error:|HTTP \d{3}|request-id/;

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, ghDir = "", ghLog = "";
const P = "/os/api/projects/alpha";

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-authors-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const projects = join(box.dir, "Projects");
  mkdirSync(join(projects, "Alpha", "Shared"), { recursive: true });
  writeFileSync(join(projects, "Alpha", "project.json"), JSON.stringify({ name: "Alpha", notes: "The new booking site for Alpha Plumbing." }));
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; });
  ghDir = join(box.dir, "fake-gh");
  ghLog = join(box.dir, "gh.log");
  mkdirSync(ghDir);
  writeFileSync(join(ghDir, "state"), "in");
  // GitHub as the stand-in keeps it: an organization's private repo, a personal one, and the people on GitHub
  writeFileSync(join(ghDir, "github.json"), JSON.stringify({
    repos: {
      "alpha-plumbing/booking-site": { id: 201, ownerType: "Organization", private: true, admin: true },
      "alpha-plumbing/booking-site-v2": { id: 202, ownerType: "Organization", private: true, admin: true },
      "sam-alpha/booking-site": { id: 203, ownerType: "User", private: true, admin: true },
    },
    users: { "kira-desktop": 1, "kira-phone": 2, "lee-desktop": 3, "lee-phone": 4, "old-desktop": 5, "old-phone": 6, "pat-desktop": 7, "pat-phone": 8 },
  }));
  srv = await start(box, { BWOS_DIST: dist, FAKE_GH_DIR: ghDir, FAKE_GH_LOG: ghLog, BWOS_GH_CACHE_MS: "0" });
  owner = client(box);
  assert.equal((await owner.put("/os/api/features", { projectRepoInvites: true })).status, 200); // the invite's own switch (off by default)
  const agent = (path: string, body: unknown) => fetch(box.base + path, {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }).then((r) => r.json());
  await owner.put(P + "/repo", { url: "https://github.com/alpha-plumbing/booking-site" });
  await agent("/os/api/agent/projects/alpha/links", { title: "Booking page preview", url: "https://example.test/preview", kind: "preview", note: "Build 4, phones first.", model: "Opus 5.5", effort: "high" });
  const robin = (await owner.post(P + "/bridge-keys", { label: "Robin", role: "collaborator" })).data;
  await fetch(`${box.base}/os/api/bridge/v1/tasks`, {
    method: "POST", headers: { authorization: `Bearer ${robin.key}`, "content-type": "application/json" },
    body: JSON.stringify({ title: "Check the booking form on Android", app: "Claude Code", model: "Sonnet 5.5", effort: "medium" }),
  });
  await owner.post(P + "/decisions", { title: "Keep the phone number at the top", rationale: "Most calls start there." });
  await agent("/os/api/agent/checks", { project: "alpha", title: "Booking smoke test", build: "Build 4", items: [{ id: "load", title: "Page loads" }], model: "gpt-6.2-sol", effort: "xhigh" });
  // Finance: one invoice, on Alpha's Billing card (Finance opens the first time it's asked)
  const { revision } = (await owner.get(P + "/billing")).data;
  const db = new DatabaseSync(join(box.dir, "finance.sqlite")), at = new Date().toISOString();
  db.prepare("insert into business_invoices (id, client_name, invoice_number, amount, status, issued_date, due_date, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)")
    .run("inv_gate", "Cedar Gate Co", "BW-INV-2026-077", "1250", "sent", "2026-12-01", "2099-01-10", "", at, at);
  db.close();
  assert.equal((await owner.put(P + "/billing", { docs: [{ kind: "invoice", id: "inv_gate" }], revision })).status, 200, "the invoice on the card");
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const dialog = `document.querySelector("dialog[open]")`;
// the key form (the PIN form above it is a .pc-key-form too, once the share link is on)
const keyForm = `${dialog}.querySelector('input[placeholder="e.g. Robin"]').closest("form")`;
const noCodeTalk = async (page: Page, where: string, inside = "document.body") =>
  assert.doesNotMatch(await page.eval<string>(`${inside}.innerText`), CODE_TALK, `${where}: no paths, keys or raw errors on screen`);
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
const scrollTo = (page: Page, el: string) => page.eval(`(${el})?.scrollIntoView({ block: "start" })`);

/** Open one of the page's folded rows ("Links", "Waiting on the Client"); which are open is kept in the browser. */
const unfold = async (page: Page, label: string) => {
  const head = `[...document.querySelectorAll(".pj-fold-head > button")].find((b) => b.querySelector(".fold-label").textContent.trim() === ${JSON.stringify(label)})`;
  await page.waitFor(head, `the ${label} row`, 15_000);
  if (await page.eval<string>(`${head}.getAttribute("aria-expanded")`) === "false") await page.click(head, label);
  await page.waitFor(`${head}.getAttribute("aria-expanded") === "true"`, `${label} open`);
};
/** Pick from a menu: its ⋯ button, then the row that starts with `words`. */
const pick = async (page: Page, menu: string, words: string) => {
  await page.click(menu, "the ⋯ menu");
  const item = `[...document.querySelectorAll('.ctx-menu [role^="menuitem"]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
  await page.waitFor(item, words);
  await page.click(item, words);
};
const newKey = async (page: Page) => {
  await page.click(button("New key", dialog), "New key");
  await page.waitFor(`${dialog}?.querySelector('input[placeholder="e.g. Robin"]')`, "the key form");
};

const SIZES = [{ name: "desktop", size: { width: 1440, height: 900 }, mobile: false }, { name: "phone", size: { width: 390, height: 844 }, mobile: true }];
for (const { name, size, mobile } of SIZES) {
  test(`${name}: the repo, the added-by lines, the invite tick and the remove tick`, { skip: SKIP }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      await unfold(page, "Links");
      await page.waitFor(`document.querySelector(".pc-repo a")?.textContent.includes("alpha-plumbing/booking-site")`, "the repo row", 15_000);

      // links: the repo, then each link; its details carry the closed added-by line
      assert.equal(await page.eval<number>(`document.querySelectorAll(".pc-links .ab").length`), 0, "who added it waits in the link's details");
      await pick(page, `document.querySelector('li.pc-link [aria-label^="More for"]')`, "Details");
      await page.waitFor(`document.querySelector(".pc-link .ab summary")`, "the link's details");
      const line = await page.eval<string>(`document.querySelector(".pc-link .ab summary").textContent`);
      assert.match(line, /^Added by Bruce’s Mira · says: Opus 5\.5, high · /, "the reported part is marked");
      assert.equal(await page.eval<string>(`document.querySelector(".pc-link .ab summary .ab-rep").textContent`), "says:");
      assert.equal(await page.eval<boolean>(`document.querySelector(".pc-link .ab").open`), false, "closed by default");
      await scrollTo(page, `document.querySelector(".pc-links")`);
      await shot(page, `${name}-0-added-by-closed`);
      await page.click(`document.querySelector(".pc-link .ab summary")`, "open the added-by line");
      const rows = await page.eval<string>(`document.querySelector(".pc-link .ab-rows").innerText`);
      for (const words of ["Person", "Bruce", "One of the owner’s agents", "AI", "Mira", "Opus 5.5", "high"]) assert.ok(rows.includes(words), words);
      assert.ok(!rows.includes("(as reported)"), "no repeated per-row suffix");
      assert.equal(await page.eval<string>(`document.querySelector(".pc-link .ab .ab-note")?.innerText ?? ""`), "App, model and reasoning level are what the AI said about itself. Not checked.");
      await noSideways(page, "project page");
      await noCodeTalk(page, "pinned links", `document.querySelector(".pc-links")`);
      await scrollTo(page, `document.querySelector(".pc-links")`);
      await shot(page, `${name}-1-project-repo-and-added-by`);

      // the tasks: a row opened says Robin's Claude Code, model and level as reported
      assert.equal(await page.eval<number>(`document.querySelectorAll(".pc-tasks .ab").length`), 0, "who added a task waits in its row");
      const task = `[...document.querySelectorAll(".pc-task-open")].find((b) => b.textContent.includes("Check the booking form on Android"))`;
      await page.click(task, "the task");
      await page.waitFor(`document.querySelector(".pc-tasks .ab summary")?.textContent.startsWith("Added by Robin’s Claude Code")`, "the task's line");
      await page.click(`document.querySelector(".pc-tasks .ab summary")`, "open the task's line");
      const taskRows = await page.eval<string>(`document.querySelector(".pc-tasks .ab-rows").innerText`);
      for (const words of ["Robin", "A project key the owner gave this person", "Claude Code", "Sonnet 5.5", "medium"]) assert.ok(taskRows.includes(words), words);
      assert.ok(!taskRows.includes("(as reported)"), "no repeated per-row suffix");
      assert.equal(await page.eval<string>(`document.querySelector(".pc-tasks .ab .ab-note")?.innerText ?? ""`), "App, model and reasoning level are what the AI said about itself. Not checked.");
      await noSideways(page, "the tasks");
      await scrollTo(page, `document.querySelector(".pc-tasks")`);
      await shot(page, `${name}-2-task-added-by-open`);
      await page.click(task, "close the task");
      await page.waitFor(`!document.querySelector(".pc-tasks .ab").getClientRects().length`, "the task closed");

      // Share → Agent Bridge Keys → New key: the invite tick, off by default
      await page.click(button("Share", `document.querySelector(".pc-header-actions")`), "Share");
      await page.waitFor(button("New key", dialog), "New key", 15_000);
      await newKey(page);
      await page.waitFor(`${dialog}?.querySelector(".pc-repo-invite input[type=checkbox]")`, "the invite tick", 15_000);
      assert.equal(await page.eval<boolean>(`${dialog}.querySelector(".pc-repo-invite input[type=checkbox]").checked`), false, "off by default");
      await page.fill(`${dialog}.querySelector('input[placeholder="e.g. Robin"]')`, `Kira ${name}`);
      await page.click(`${dialog}.querySelector(".pc-repo-invite input[type=checkbox]")`, "tick the invite");
      await page.waitFor(`${dialog}.querySelector('.pc-repo-invite input[placeholder="e.g. robin-dev"]')`, "the GitHub name field");
      await page.fill(`${dialog}.querySelector('.pc-repo-invite input[placeholder="e.g. robin-dev"]')`, `kira-${name}`);
      await page.settle();
      const box$ = await page.eval<string>(`${dialog}.querySelector(".pc-repo-invite").innerText`);
      assert.match(box$, /Also invite them to the project’s private repo/);
      assert.match(box$, /with read access: they can see and copy the code, not change it/);
      await noSideways(page, "share window");
      await scrollTo(page, keyForm);
      await shot(page, `${name}-3-share-invite-tick`);
      writeFileSync(ghLog, "");
      await page.click(button("Make key", keyForm), "Make key");
      await page.waitFor(`${dialog}.querySelector(".pc-key-reveal .pc-invite-note")?.innerText.includes("GitHub invited kira-${name}")`, "the invite result");
      assert.match(await page.eval<string>(`${dialog}.querySelector(".pc-key-reveal .pc-invite-note").innerText`), /GitHub shows read access/, "what GitHub confirmed");
      const argv = readFileSync(ghLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args).filter((a) => a[0] === "api" && a.includes("PUT"));
      assert.deepEqual(argv, [["api", "--hostname", "github.com", "-X", "PUT", `repositories/201/collaborators/kira-${name}`, "-f", "permission=pull"]]);
      await noCodeTalk(page, "invite result", `${dialog}.querySelector(".pc-invite-note")`);
      await scrollTo(page, `${dialog}.querySelector(".pc-key-reveal")`);
      await shot(page, `${name}-4-share-invite-sent`);
      await page.click(button("Done", `${dialog}.querySelector(".pc-key-reveal")`), "Done");

      // revoke: "Also remove them from the repo", off by default
      const row = `[...${dialog}.querySelectorAll(".pc-key-row")].find((r) => r.innerText.includes("Kira ${name}"))`;
      await page.waitFor(`(${row})?.innerText.includes("Invited to the repo: kira-${name} (read)")`, "the key's repo line");
      await page.click(button("Revoke", row), "Revoke");
      // the OS's own question (src/components/Dialog.tsx), with the remove tick inside it
      const ask = `document.querySelector(".dlg-confirm")`;
      await page.waitFor(`${ask}?.querySelector(".pc-confirm-check input[type=checkbox]")`, "the remove tick");
      assert.equal(await page.eval<boolean>(`${ask}.querySelector(".pc-confirm-check input[type=checkbox]").checked`), false, "off by default");
      await page.click(`${ask}.querySelector(".pc-confirm-check input[type=checkbox]")`, "tick remove");
      await noSideways(page, "revoke step");
      await shot(page, `${name}-5-revoke-remove-tick`);
      writeFileSync(ghLog, "");
      await page.click(button("Revoke", ask), "Revoke (the question)");
      await page.waitFor(`${dialog}.querySelector(".pc-invite-note")?.innerText.includes("GitHub took kira-${name} off")`, "the removal result");
      const removed = readFileSync(ghLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args).filter((a) => a[0] === "api" && a.includes("DELETE"));
      assert.ok(removed.length > 0 && removed.every((a) => /^repositories\/201\//.test(a[5])), `every removal goes to the repo by its number: ${JSON.stringify(removed)}`);
      const github = JSON.parse(readFileSync(join(ghDir, "github.json"), "utf8")).repos["alpha-plumbing/booking-site"];
      assert.deepEqual(github.invitations.filter((i: any) => i.login === `kira-${name}`), [], "the invite is gone on GitHub");
      await page.click(`${dialog}.querySelector('.modal-head [aria-label^="Close"]')`, "close Share");

      // gh not signed in: the box says so and links GitHub's own page, no tick
      writeFileSync(join(ghDir, "state"), "out");
      await page.click(button("Share", `document.querySelector(".pc-header-actions")`), "Share again");
      await page.waitFor(`${dialog}?.querySelector(".pc-invite-note a")`, "GitHub's own page");
      assert.equal(await page.eval<string>(`${dialog}.querySelector(".pc-invite-note a").getAttribute("href")`), "https://github.com/alpha-plumbing/booking-site/settings/access");
      await newKey(page);
      assert.equal(await page.eval<boolean>(`!!${dialog}.querySelector(".pc-repo-invite")`), false, "no tick that can't work");
      await noCodeTalk(page, "signed out", dialog);
      await scrollTo(page, `${dialog}.querySelector(".pc-invite-note")`);
      await shot(page, `${name}-6-share-gh-signed-out`);
      writeFileSync(join(ghDir, "state"), "in");
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally { await page.close(); }
  });

  test(`${name}: folding a row keeps what was typed in it, out of sight, out of Tab's way and off a screen reader`, { skip: SKIP }, async () => {
    const task = (await owner.post(P + "/tasks", { title: `Paint the gate ${name}`, note: "Two coats." })).data;
    const finished = (await owner.post(P + "/tasks", { title: `Order the hinges ${name}` })).data;
    await owner.patch(`${P}/tasks/${finished.id}`, { status: "done" });
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await page.goto(`${box.base}/?view=projects`);
      await page.eval(`localStorage.removeItem("bwos.project.open"); true`); // (the tests before this one opened rows)
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      const head = (label: string) => `[...document.querySelectorAll(".pj-fold-head > button")].find((b) => b.querySelector(".fold-label").textContent.trim() === ${JSON.stringify(label)})`;
      /** Folds it, checks nothing of `inside` can be seen, reached with Tab or read out, then opens it again. */
      const foldAndBack = async (button$: string, inside: string, field: string, what: string) => {
        await page.click(button$, `fold ${what}`);
        await page.waitFor(`(${button$}).getAttribute("aria-expanded") === "false"`, `${what} folded`);
        assert.equal(await page.eval<number>(`(${inside}).getClientRects().length`), 0, `${what}: out of sight`);
        assert.ok(!(await page.ax()).includes(field), `${what}: a screen reader isn't told about "${field}"`);
        await page.eval(`(${button$}).focus(); true`);
        await page.press("Tab");
        assert.equal(await page.eval<boolean>(`(${inside}).contains(document.activeElement)`), false, `${what}: Tab goes past it`);
        await page.click(button$, `open ${what}`);
        await page.waitFor(`(${button$}).getAttribute("aria-expanded") === "true" && (${inside}).getClientRects().length`, `${what} open again`);
        assert.ok((await page.ax()).includes(field), `${what}: "${field}" is back`);
      };

      // Links: a link half filled in
      await page.waitFor(head("Links"), "the Links row", 15_000);
      assert.equal(await page.eval<number>(`document.querySelectorAll(".pc-links").length`), 0, "nothing in Links is drawn before it's opened");
      await unfold(page, "Links");
      const form = `document.querySelector(".pc-links .pc-link-form")`, field = (label: string) => `[...${form}.querySelectorAll("label.field")].find((l) => l.textContent.startsWith(${JSON.stringify(label)})).querySelector("input, textarea")`;
      await page.click(button("Add link", `document.querySelector(".pc-links")`), "Add link");
      await page.waitFor(form, "the link form");
      await page.fill(field("Title"), "The gate's colours");
      await page.fill(field("Web address"), "https://example.test/colours");
      await foldAndBack(head("Links"), `document.querySelector(".pc-links")`, "Web address", "Links");
      assert.deepEqual(await page.eval(`[${field("Title")}.value, ${field("Web address")}.value]`), ["The gate's colours", "https://example.test/colours"], "the link as it was left");
      await page.click(button("Cancel", form), "Cancel");
      await page.waitFor(`!${form}`, "Cancel puts it away");
      await page.click(button("Add link", `document.querySelector(".pc-links")`), "Add link again");
      assert.equal(await page.eval<string>(`${field("Title")}.value`), "", "a new one starts empty");

      // the client portal, not used yet: a row with rows in it. A half-typed ask is kept, and with its Quotes & Invoices
      // folded, how that row stands is read once (the money itself: the next test)
      const billing = `performance.getEntriesByType("resource").filter((r) => r.name.endsWith("${P}/billing")).length`;
      assert.equal(await page.eval<number>(billing), 0, "nothing read for the portal before it's opened");
      await unfold(page, "Client Portal");
      await page.waitFor(`${head("Quotes & Invoices")}?.textContent.includes("1 attached")`, "how its quotes and invoices stand");
      await unfold(page, "Waiting on the Client");
      const portal = `document.querySelector(".pp")`, ask$ = `${portal}.querySelector(".pp-form input")`;
      await page.click(button("Ask the client", portal), "Ask the client");
      await page.fill(ask$, "Confirm the gate's width");
      await foldAndBack(head("Waiting on the Client"), `${portal}.querySelector(".pp-form")`, "What you need", "Waiting on the Client");
      await foldAndBack(head("Client Portal"), portal, "What you need", "Client Portal");
      assert.equal(await page.eval<string>(`${ask$}.value`), "Confirm the gate's width", "the ask as it was left");
      assert.equal(await page.eval<number>(billing), 1, "folding and opening the portal reads nothing again");

      // a task: its note and who has it, half changed; then the same in the finished ones, with their list folded too
      const row = (title: string) => `[...document.querySelectorAll(".pc-task")].find((t) => t.querySelector(".pc-task-title").textContent.startsWith(${JSON.stringify(title)}))`;
      const inRow = (title: string, sel: string) => `${row(title)}.querySelector(${JSON.stringify(sel)})`;
      const typed = (title: string) => page.eval<string[]>(`[${inRow(title, ".pc-task-edit input")}.value, ${inRow(title, ".pc-task-edit textarea")}.value]`);
      const edit = async (title: string) => {
        await page.click(inRow(title, ".pc-task-open"), title);
        await page.click(inRow(title, ".pc-edit-task"), "its note and who has it");
        await page.fill(inRow(title, ".pc-task-edit input"), "Robin");
        await page.fill(inRow(title, ".pc-task-edit textarea"), "Half a note");
      };
      await edit(task.title);
      await foldAndBack(inRow(task.title, ".pc-task-open"), inRow(task.title, ".pc-task-more"), "Assignee", "the task");
      assert.deepEqual(await typed(task.title), ["Robin", "Half a note"], "the edit as it was left");
      await page.click(button("Cancel", row(task.title)), "Cancel");
      await page.waitFor(`${inRow(task.title, ".pc-note")}?.textContent === "Two coats."`, "Cancel leaves the note as it was");
      await page.click(inRow(task.title, ".pc-edit-task"), "edit again");
      assert.deepEqual(await typed(task.title), ["", "Two coats."], "after Cancel an edit starts from the task");
      await page.click(button("Cancel", row(task.title)), "Cancel");

      const done = `document.querySelector(".pc-task-done > button")`;
      await page.click(done, "Done");
      await page.waitFor(row(finished.title), "the finished task");
      await edit(finished.title);
      await foldAndBack(done, `document.querySelector(".pc-task-done ~ .pc-task-list")`, "Assignee", "Done");
      assert.deepEqual(await typed(finished.title), ["Robin", "Half a note"], "the finished task's edit as it was left");
      await page.click(button("Save", row(finished.title)), "Save");
      await page.waitFor(`!${inRow(finished.title, ".pc-task-edit")}`, "Save ends the edit");
      const saved = (await owner.get(P + "/collab")).data.tasks.find((t: any) => t.id === finished.id);
      assert.deepEqual([saved.assignee, saved.note], ["Robin", "Half a note"], "and it was saved");

      // someone else's note, written while an edit was folded away, isn't undone by saving the rest of it
      await page.click(inRow(task.title, ".pc-edit-task"), "edit once more");
      await page.fill(inRow(task.title, ".pc-task-edit input"), "Robin");
      await page.click(inRow(task.title, ".pc-task-open"), "fold it");
      await owner.patch(`${P}/tasks/${task.id}`, { note: "Three coats." });
      const reads = `performance.getEntriesByType("resource").filter((r) => r.name.endsWith("${P}/collab")).length`, before = await page.eval<number>(reads);
      await page.eval(`window.dispatchEvent(new Event("focus")); true`);
      await page.waitFor(`${reads} > ${before}`, "the page reads the project again");
      await page.settle();
      await page.click(inRow(task.title, ".pc-task-open"), "open it");
      await page.click(button("Save", row(task.title)), "Save");
      await page.waitFor(`${inRow(task.title, ".pc-note")}?.textContent === "Three coats."`, "the newer note stands");
      const after = (await owner.get(P + "/collab")).data.tasks.find((t: any) => t.id === task.id);
      assert.deepEqual([after.assignee, after.note], ["Robin", "Three coats."], "only what was changed is saved");

      // a claimed task, half edited and folded, marked done: its words wait under Done; someone else reopens it: still there
      const tick = (title: string) => inRow(title, ".pc-task-status");
      const stateIs = (words: string) => page.waitFor(`${tick(task.title)}?.getAttribute("aria-label").includes(", ${words}.") && !${tick(task.title)}.disabled`, `the task: ${words}`);
      await stateIs("Claimed"); // (someone has it, so it's claimed)
      await page.click(inRow(task.title, ".pc-edit-task"), "edit the claimed task");
      await page.fill(inRow(task.title, ".pc-task-edit textarea"), "Primer first");
      await page.click(inRow(task.title, ".pc-task-open"), "fold it");
      await page.click(tick(task.title), "Mark done");
      await stateIs("Done");
      const list = (title: string) => page.eval<boolean>(`!!${row(title)}.closest(".pc-task-done ~ .pc-task-list")`);
      assert.equal(await list(task.title), true, "it's under Done now");
      assert.deepEqual(await typed(task.title), ["Robin", "Primer first"], "with the edit as it was left");
      await owner.patch(`${P}/tasks/${task.id}`, { status: "open" });
      await page.eval(`window.dispatchEvent(new Event("focus")); true`);
      await stateIs("Open");
      assert.equal(await list(task.title), false, "back in the list");
      assert.deepEqual(await typed(task.title), ["Robin", "Primer first"], "and the edit with it");

      // a slow Save: what's typed while it's on its way stays, and is what the next Save sends
      await page.eval(`(() => { const real = window.fetch; window.fetch = (to, o) => o?.method === "PATCH" ? new Promise((go) => { window.__answer = () => { window.fetch = real; go(real(to, o)); }; }) : real(to, o); return true; })()`);
      await page.click(button("Save", row(task.title)), "Save");
      await page.waitFor(`window.__answer`, "the save on its way");
      await page.fill(inRow(task.title, ".pc-task-edit textarea"), "Primer first, then two coats");
      await page.eval(`window.__answer(); true`);
      await page.waitFor(`!${tick(task.title)}.disabled`, "the save answered");
      assert.deepEqual(await typed(task.title), ["Robin", "Primer first, then two coats"], "the newer words are still in the editor");
      const noteNow = async () => (await owner.get(P + "/collab")).data.tasks.find((t: any) => t.id === task.id).note;
      assert.equal(await noteNow(), "Primer first", "the first save took");
      await page.click(button("Save", row(task.title)), "Save again");
      await page.waitFor(`${inRow(task.title, ".pc-note")}?.textContent === "Primer first, then two coats"`, "saved, and the editor closed");
      assert.equal(await noteNow(), "Primer first, then two coats");
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally {
      await page.close();
      for (const t of [task, finished]) await owner.del(`${P}/tasks/${t.id}`);
    }
  });

  test(`${name}: a folded Client Portal, or a locked Finance, leaves no name, number or amount on the page`, { skip: SKIP }, async () => {
    const page = await chrome!.newPage(size, { mobile }), other = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    const PIN = "4821";
    assert.equal((await owner.post("/os/api/finance/lock/set", { pin: PIN })).status, 200, "a PIN on Finance");
    try {
      // (the other tab is the same browser: locking there locks here)
      await other.goto(`${box.base}/?view=projects`);
      const finance = async (what: "lock" | "unlock") => assert.equal(await other.eval<number>(`fetch("/os/api/finance/lock/${what}", { method: "POST", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(what === "unlock" ? { pin: PIN } : {}))} }).then((r) => r.status)`), 200, `Finance: ${what}`);
      await finance("unlock");
      await page.goto(`${box.base}/?view=projects`);
      await page.eval(`localStorage.removeItem("bwos.project.open"); true`);
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      await page.front();
      const head = (label: string) => `[...document.querySelectorAll(".pj-fold-head > button")].find((b) => b.querySelector(".fold-label").textContent.trim() === ${JSON.stringify(label)})`;
      const money = `["Cedar Gate Co", "BW-INV-2026-077", "1,250.00"].filter((x) => document.body.textContent.includes(x))`, card = `document.querySelector(".pp-billing")`;
      const none = async (when: string) => assert.deepEqual(await page.eval<string[]>(money), [], when);
      const all = (when: string) => page.waitFor(`${money}.length === 3`, when);
      const fold = async (label: string) => { await page.click(head(label), `fold ${label}`); await page.waitFor(`${head(label)}.getAttribute("aria-expanded") === "false"`, `${label} folded`); };
      const LOCKED = "Finance is locked. Unlock it in Finance";
      const back = `window.dispatchEvent(new Event("focus")); true`; // (as coming back to this tab does)

      await unfold(page, "Client Portal");
      await unfold(page, "Quotes & Invoices");
      await all("the invoice on the card, Finance unlocked");

      // folded, it's off the page; locked in the other tab, it doesn't come back, not even for a moment
      await fold("Client Portal");
      await none("the portal folded: nothing of Finance is left on the page");
      await finance("lock");
      await page.eval(`(() => { window.__shown = []; new MutationObserver(() => window.__shown.push(...${money})).observe(document.body, { childList: true, subtree: true, characterData: true }); return true; })()`);
      await unfold(page, "Client Portal");
      await page.waitFor(`${card}?.textContent.includes(${JSON.stringify(LOCKED)})`, "the card says Finance is locked");
      await page.settle();
      await none("opened again with Finance locked");
      assert.deepEqual(await page.eval<string[]>(`window.__shown`), [], "never drawn while it asked");
      await page.waitFor(`${head("Quotes & Invoices")}.textContent.includes("Finance is locked")`, "and so does its row");

      // unlocked again, it's back; its own row folded drops it too, and the row still says how it stands
      await finance("unlock");
      await page.eval(back);
      await all("back once Finance is unlocked");
      await fold("Quotes & Invoices");
      await none("its own row folded");
      assert.match(await page.eval<string>(`${head("Quotes & Invoices")}.textContent`), /1 attached/, "how many is still said");
      await unfold(page, "Quotes & Invoices");
      await all("open again");

      // left open while Finance is locked elsewhere: gone when he's back at this tab
      await finance("lock");
      await page.eval(back);
      await page.waitFor(`${card}?.textContent.includes(${JSON.stringify(LOCKED)})`, "locked while it was open");
      await none("locked while it was open");
      await shot(page, `${name}-14-portal-finance-locked`);
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally {
      await page.close();
      await other.close();
      assert.equal((await owner.post("/os/api/finance/lock/reset", { login: TOKEN })).status, 200, "the PIN off again");
    }
  });

  test(`${name}: GitHub access the owner must see: a personal repo's one level, "Still has repo access", a changed repo`, { skip: SKIP }, async () => {
    const github = () => JSON.parse(readFileSync(join(ghDir, "github.json"), "utf8"));
    const setGithub = (edit: (g: any) => void) => { const g = github(); edit(g); writeFileSync(join(ghDir, "github.json"), JSON.stringify(g)); };
    const folder = (await owner.get(P + "/collab")).data.folder as string;
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    // keys made here through the API: open the project afresh so the page has them
    const openProject = async () => {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      await unfold(page, "Links");
      await page.waitFor(`document.querySelector(".pc-repo a")`, "the repo row", 15_000);
    };
    const openShare = async () => {
      await page.click(button("Share", `document.querySelector(".pc-header-actions")`), "Share");
      await page.waitFor(`${dialog}?.querySelector(".pc-bridge")`, "the Share window", 15_000);
    };
    const closeShare = () => page.click(`${dialog}.querySelector('.modal-head [aria-label^="Close"]')`, "close Share");
    const confirmRemoval = async (login: string) => {
      const ask = 'document.querySelector("dialog.dlg-confirm[open]")';
      await page.waitFor(`${ask}?.querySelector(".modal-title")?.textContent === ${JSON.stringify(`Take ${login} off alpha-plumbing/booking-site?`)}`, "confirm the person and repo");
      await page.click(button("Take off", ask), "Take off in the question");
    };
    try {
      // a personal account's repo: the tick's own line says GitHub gives write, for a viewer key too
      await owner.put(P + "/repo", { url: "https://github.com/sam-alpha/booking-site" });
      await openProject();
      await page.waitFor(`document.querySelector(".pc-repo a")?.textContent.includes("sam-alpha/booking-site")`, "the repo row", 15_000);
      await openShare();
      await newKey(page);
      await page.waitFor(`${dialog}.querySelector(".pc-repo-invite")`, "the invite tick");
      const line = await page.eval<string>(`${dialog}.querySelector(".pc-repo-invite").innerText`);
      assert.match(line, /GitHub only has one access level on a personal repo: they will be able to change the code\./);
      assert.equal(await page.eval<boolean>(`${dialog}.querySelector(".pc-repo-invite input[type=checkbox]").checked`), false, "still off by default");
      await noSideways(page, "personal repo");
      await scrollTo(page, keyForm);
      await shot(page, `${name}-8-share-personal-repo`);
      await closeShare();

      // a removal GitHub won't finish: the key is revoked, the access stays listed with Try again and GitHub's page
      await owner.put(P + "/repo", { url: "https://github.com/alpha-plumbing/booking-site" });
      const lee = (await owner.post(P + "/bridge-keys", { label: `Lee ${name}`, role: "collaborator", inviteRepo: true, github: `lee-${name}`,
        repo: "https://github.com/alpha-plumbing/booking-site", repoId: 201, folder, access: "write" })).data;
      assert.equal(lee.repoInvite.ok, true, lee.repoInvite.message);
      setGithub((g) => { g.fail = { "DELETE invitations": "500" }; });
      await openProject();
      await openShare();
      const row = `[...${dialog}.querySelectorAll(".pc-key-row")].find((r) => r.innerText.includes("Lee ${name}"))`;
      await page.waitFor(`(${row})`, "Lee's key");
      await page.click(button("Revoke", row), "Revoke");
      await page.waitFor(`document.querySelector(".dlg-confirm .pc-confirm-check input[type=checkbox]")`, "the question");
      await page.click(`document.querySelector(".dlg-confirm .pc-confirm-check input[type=checkbox]")`, "tick remove");
      await page.click(button("Revoke", `document.querySelector(".dlg-confirm")`), "Revoke (the question)");
      const left = `${dialog}.querySelector(".pc-repo-left")`;
      await page.waitFor(`(${left})?.innerText.includes("lee-${name}") && (${left}).innerText.includes("Try again")`, "Still has repo access, after the removal didn't finish");
      const leftText = await page.eval<string>(`(${left}).innerText`);
      assert.match(leftText, /Still has repo access/);
      assert.match(leftText, /Try again/);
      assert.equal(await page.eval<string>(`(${left}).querySelector("a").getAttribute("href")`), "https://github.com/alpha-plumbing/booking-site/settings/access");
      assert.match(await page.eval<string>(`${dialog}.querySelector(".pc-invite-failed:not(.pc-repo-left)")?.innerText ?? ""`), /may still have access/);
      await noCodeTalk(page, "still has repo access", dialog);
      await noSideways(page, "still has repo access");
      await scrollTo(page, left);
      await shot(page, `${name}-9-share-still-has-repo-access`);
      setGithub((g) => { g.fail = {}; });
      await page.click(button("Try again", left), "Try again");
      await confirmRemoval(`lee-${name}`);
      await page.waitFor(`!${dialog}.querySelector(".pc-repo-left")`, "gone once GitHub took them off");
      assert.deepEqual(github().repos["alpha-plumbing/booking-site"].invitations.filter((i: any) => i.login === `lee-${name}`), []);
      await closeShare();

      // the project's repo changed while someone is on the old one: the project page and the Share window say who
      const old = (await owner.post(P + "/bridge-keys", { label: `Old ${name}`, role: "viewer", inviteRepo: true, github: `old-${name}`,
        repo: "https://github.com/alpha-plumbing/booking-site", repoId: 201, folder, access: "read" })).data;
      assert.equal(old.repoInvite.ok, true, old.repoInvite.message);
      await owner.put(P + "/repo", { url: "https://github.com/alpha-plumbing/booking-site-v2" });
      await openProject();
      const waits = `[...document.querySelectorAll('[aria-label="Needs you"] .need')].find((n) => n.innerText.includes("old-${name}"))`;
      await page.waitFor(`(${waits})?.innerText.includes("still has access on an old repo")`, "the old repo's access waits at the top of the page", 15_000);
      await scrollTo(page, waits);
      await shot(page, `${name}-10-project-repo-changed`);
      await openShare();
      await page.waitFor(`(${left})?.innerText.includes("old-${name}")`, "the old repo's access listed");
      assert.match(await page.eval<string>(`(${left}).innerText`), /old repo/);
      await newKey(page);
      await page.waitFor(`${dialog}.querySelector(".pc-repo-invite")`, "the new repo's invite tick");
      await noCodeTalk(page, "repo changed", dialog);
      await noSideways(page, "repo changed");
      await scrollTo(page, left);
      await shot(page, `${name}-11-share-repo-changed`);
      await page.click(button("Take them off the repo", left), "Take them off");
      await confirmRemoval(`old-${name}`);
      await page.waitFor(`!(${left})?.innerText.includes("old-${name}")`, "taken off the old repo");
      assert.deepEqual(github().repos["alpha-plumbing/booking-site"].invitations.filter((i: any) => i.login === `old-${name}`), []);
      await closeShare();
      await owner.del(`${P}/bridge-keys/${old.record.id}`);
      await owner.put(P + "/repo", { url: "https://github.com/alpha-plumbing/booking-site" });
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally {
      await page.close();
      setGithub((g) => { g.fail = {}; });
    }
  });

  test(`${name}: access GitHub already gives needs the owner's yes; with the switch off the Share window only links GitHub`, { skip: SKIP }, async () => {
    const github = () => JSON.parse(readFileSync(join(ghDir, "github.json"), "utf8"));
    const setGithub = (edit: (g: any) => void) => { const g = github(); edit(g); writeFileSync(join(ghDir, "github.json"), JSON.stringify(g)); };
    const page = await chrome!.newPage(size, { mobile });
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    const openShare = async () => {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Alpha")`, "Alpha");
      await unfold(page, "Links");
      await page.waitFor(`document.querySelector(".pc-repo a")`, "the repo row", 15_000);
      await page.click(button("Share", `document.querySelector(".pc-header-actions")`), "Share");
      await page.waitFor(`${dialog}?.querySelector(".pc-bridge")`, "the Share window", 15_000);
    };
    try {
      // pat is already an admin on the repo, given on GitHub: a read invite names that and waits for the owner's yes
      setGithub((g) => { g.repos["alpha-plumbing/booking-site"].collaborators = { ...g.repos["alpha-plumbing/booking-site"].collaborators, [`pat-${name}`]: "admin" }; });
      await openShare();
      await newKey(page);
      await page.waitFor(`${dialog}.querySelector(".pc-repo-invite input[type=checkbox]")`, "the invite tick");
      await page.fill(`${dialog}.querySelector('input[placeholder="e.g. Robin"]')`, `Pat ${name}`);
      await page.click(`${dialog}.querySelector(".pc-repo-invite input[type=checkbox]")`, "tick the invite");
      await page.waitFor(`${dialog}.querySelector('.pc-repo-invite input[placeholder="e.g. robin-dev"]')`, "the GitHub name field");
      await page.fill(`${dialog}.querySelector('.pc-repo-invite input[placeholder="e.g. robin-dev"]')`, `pat-${name}`);
      writeFileSync(ghLog, "");
      await page.click(button("Make key", keyForm), "Make key");
      const note = `${dialog}.querySelector(".pc-repo-existing")`;
      await page.waitFor(`(${note})?.innerText.includes("admin")`, "the already-has-access note");
      const words = await page.eval<string>(`(${note}).innerText`);
      assert.match(words, new RegExp(`GitHub already gives pat-${name} admin \\(full control\\) access on alpha-plumbing/booking-site, given on GitHub, not by this OS\\. Sending this invite changes it to read\\.`));
      assert.match(words, /Go ahead/);
      const puts = () => readFileSync(ghLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).args).filter((a) => a[0] === "api" && a.includes("PUT"));
      assert.deepEqual(puts(), [], "nothing sent to GitHub before the owner's yes");
      assert.equal((await owner.get(P + "/collab")).data.bridgeKeys.some((k: any) => k.label === `Pat ${name}`), false, "no key made yet");
      await noCodeTalk(page, "already has access", dialog);
      await noSideways(page, "already has access");
      await scrollTo(page, note);
      await shot(page, `${name}-12-share-already-has-access`);
      await page.click(button("Go ahead", note), "Go ahead");
      await page.waitFor(`${dialog}.querySelector(".pc-key-reveal .pc-invite-note")`, "the invite result");
      assert.deepEqual(puts().map((a) => a[5]), [`repositories/201/collaborators/pat-${name}`], "sent once, after the yes");
      assert.equal(github().repos["alpha-plumbing/booking-site"].collaborators[`pat-${name}`], "read");
      await page.click(button("Done", `${dialog}.querySelector(".pc-key-reveal")`), "Done");

      // the switch off: no tick, no "Still has repo access", no GitHub call; the repo and GitHub's own page stay
      assert.equal((await owner.put("/os/api/features", { projectRepoInvites: false })).status, 200);
      writeFileSync(ghLog, "");
      await openShare();
      const off = `${dialog}.querySelector(".pc-bridge .pc-invite-note")`;
      await page.waitFor(`(${off})?.innerText.includes("managed on GitHub’s own page")`, "the plain note");
      assert.equal(await page.eval<string>(`(${off}).querySelector("a").getAttribute("href")`), "https://github.com/alpha-plumbing/booking-site/settings/access");
      await newKey(page);
      assert.equal(await page.eval<boolean>(`!!${dialog}.querySelector(".pc-repo-invite, .pc-repo-left")`), false, "no tick, no repo list");
      const pat = `[...${dialog}.querySelectorAll(".pc-key-row")].find((r) => r.innerText.includes("Pat ${name}"))`;
      await page.waitFor(`(${pat})`, "Pat's key");
      assert.equal(await page.eval<boolean>(`${button("Invite to repo", pat)} !== undefined`), false, "no Invite to repo");
      assert.match(await page.eval<string>(`document.querySelector(".pc-repo a").textContent`), /alpha-plumbing\/booking-site/, "the repo stays on the page");
      await page.settle();
      assert.equal(readFileSync(ghLog, "utf8"), "", "gh never started");
      await noCodeTalk(page, "switch off", dialog);
      await noSideways(page, "switch off");
      await scrollTo(page, `${dialog}.querySelector(".pc-bridge")`);
      await shot(page, `${name}-13-share-switch-off`);
      assert.deepEqual(page.errors, [], "no errors in the page");
    } finally {
      await page.close();
      await owner.put("/os/api/features", { projectRepoInvites: true });
      // leave nothing behind for the next screen: Pat's key, and the access this test gave
      const collab = (await owner.get(P + "/collab")).data;
      const pat = collab.bridgeKeys.find((k: any) => k.label === `Pat ${name}` && !k.revokedAt);
      if (pat) await owner.del(`${P}/bridge-keys/${pat.id}`);
      for (const g of (collab.repoGrants ?? []).filter((g: any) => g.login === `pat-${name}` && g.holding)) await owner.post(`${P}/repo-grants/${g.id}/remove`, { folder: collab.folder });
      assert.equal(((await owner.get(P + "/collab")).data.repoGrants ?? []).some((g: any) => g.login === `pat-${name}` && g.holding), false, "Pat's access is off again");
    }
  });

  test(`${name}: the share page's added-by line, without script`, { skip: SKIP }, async () => {
    const share = (await owner.put(P + "/share", { enabled: true, showLinks: true, showTasks: true, showChecks: true, showDecisions: true })).data;
    const page = await chrome!.newPage(size, { mobile });
    try {
      await page.goto(`${box.base}/share/p/${share.token}`);
      await page.waitFor(`document.querySelector("p.by")`, "the added-by line");
      // a guest sees the person: the owner's agent is the owner, and what the AI reported about itself isn't shown
      assert.match(await page.eval<string>(`document.querySelector("#links p.by").textContent`), /^Added by Bruce · [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
      const text = await page.eval<string>(`document.body.innerText`);
      for (const words of ["Mira", "Opus 5.5", "says:", "App, model and reasoning level"]) assert.ok(!text.includes(words), words);
      assert.match(await page.eval<string>(`document.querySelector(".repo").innerText`), /github\.com\/alpha-plumbing\/booking-site/);
      await noSideways(page, "share page");
      await noCodeTalk(page, "share page");
      await scrollTo(page, `document.querySelector("#links")`);
      await shot(page, `${name}-7-share-page-added-by`);
    } finally {
      await page.close();
      await owner.put(P + "/share", { enabled: false });
    }
  });
}
