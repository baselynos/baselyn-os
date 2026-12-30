// "Where we left off" on screen (src/views/left-off.tsx), desktop 1440 and phone 390: the project page's card with a note
// (drawn as text-only Markdown, who and when, Edit; a long one clamped with "Show full note"), editing (the editor locked
// while a save is out), the choice when the file changed meanwhile (nothing saved until the owner picks; both columns
// start at Now), the empty state's Start the note, and a project chat header's chip that opens the note. A picture in
// the note is never fetched. Phone buttons are at least 44px tall. Nothing on screen names a path, a code or a raw error. A stand-in Hermes and a temp project root (never a real one). `npm test` runs it when Chrome is
// there; BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves the pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

let dist = "", chrome: Browser | null = null, hermes: Server, box: Box, srv: ChildProcess, shed = "", chat = "";
const NOTE = () => join(shed, "Where we left off.md");
const SAMPLE = [
  "# Where we left off: Garden Shed", "Updated Dec 4, 2026, 2:10 PM by Mira", "",
  "## Now", "Walls and roof are framed. The door opening is 36 in.; the pre-hung door is on order.", "",
  "## Decided", "- Dec 4: cedar siding, not T1-11", "- Dec 2: metal roof in charcoal", "",
  "## Open", "- Hinge side for the door: waiting on Bruce", "- Delivery date for the door: waiting on the lumber yard", "",
  "## Next", "- Order the siding once the door is in", "",
  "![site photo](http://127.0.0.1:9/never-fetched.png)", "",
].join("\n");
const LONG = SAMPLE + Array.from({ length: 40 }, (_, i) => `- Older item ${i + 1}: something decided a while back`).join("\n") + "\n";
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|[0-9a-f]{32}|Error:/;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-leftoff-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const root = join(box.dir, "nas", "Bruce", "20 - Business");
  shed = join(root, "Garden Shed");
  for (const d of ["Assets/Images", "Assets/Video", "Assets/Audio", "Assets/Motion", "Assets/Voice", "Assets/YouTube", "Chats", "Docs", "Web", "Files", "Shared"]) mkdirSync(join(shed, d), { recursive: true });
  writeFileSync(join(shed, "project.json"), JSON.stringify({ name: "Garden Shed", kind: "mine", color: "#3fa37a", status: "active" }));
  const sessions: Record<string, any[]> = {};
  hermes = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/sessions" && req.method === "POST") { const id = "shed_chat_1"; sessions[id] = []; return res.end(JSON.stringify({ session: { id } })); }
    if (url.pathname === "/api/sessions") return res.end(JSON.stringify({ data: Object.keys(sessions).map((id) => ({ id, title: "Shed door", source: "api_server", started_at: Date.now() / 1000 - 600, last_activity_at: Date.now() / 1000 - 60 })) }));
    const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (msgs) return res.end(JSON.stringify({ data: [
      { id: 1, role: "user", content: "Which side should the door hinge on?", timestamp: Date.now() / 1000 - 300 },
      { id: 2, role: "assistant", content: "Left, so it swings against the wall. I've put it in the project's note as waiting on you.", timestamp: Date.now() / 1000 - 290 },
    ] }));
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  const home = join(box.dir, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true });
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
    c.projects = { roots: [{ path: root, kind: "mine" }] };
  });
  srv = await start(box, { BWOS_DIST: dist, HOME: home, HERMES_HOME: join(home, ".hermes"), BWOS_HERMES_HOME: join(home, ".hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  chat = (await client(box).post("/os/api/projects/garden-shed/chats", { profile: "default" })).data.id;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  hermes?.closeAllConnections?.();
  hermes?.close();
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const SIZES = [{ name: "desktop", size: { width: 1440, height: 900 }, mobile: false }, { name: "phone", size: { width: 390, height: 844 }, mobile: true }];
const card = `document.querySelector(".lo-card")`;
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;

async function openProject(page: Page) {
  await page.goto(`${box.base}/?view=projects`);
  await page.waitFor(`document.querySelector(".pj-card")`, "the project card", 20_000);
  await page.click(`document.querySelector(".pj-card")`, "the project card");
  await page.waitFor(`${card} && !${card}.textContent.includes("Loading…")`, "the note card", 15_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
}
// every button in the card, the opener and the pop-up: at least 44px tall on a phone
const tapTargets = async (page: Page, where: string) => {
  const small = await page.eval<string[]>(`[...document.querySelectorAll(".lo-card button, .lo-open, .lo-pop button")].filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.textContent.trim() || b.getAttribute("aria-label"))`);
  assert.deepEqual(small, [], `${where}: phone tap targets`);
};
const noPictures = async (page: Page, where: string) =>
  assert.equal(await page.eval<number>(`document.querySelectorAll(".lo-card img, .lo-pop img").length`), 0, `${where}: no picture from the note`);
const noCodeTalk = async (page: Page, where: string) => {
  // the note's own card and opener
  const text = await page.eval<string>(`[...document.querySelectorAll(".lo-card, .lo-pop, .lo-open")].map((e) => e.innerText + " " + (e.getAttribute("title") ?? "")).join("\\n")`);
  assert.ok(text.trim(), `${where}: something to read`);
  assert.doesNotMatch(text, CODE_TALK, `${where}: no paths, hashes or raw errors on screen`);
};

for (const { name, size, mobile } of SIZES) {
  test(`${name}: the note, editing, the changed-meanwhile choice, the empty state, and the chat's opener`, { skip: SKIP }, async () => {
    writeFileSync(NOTE(), SAMPLE);
    const page = await chrome!.newPage(size, { mobile });
    if (mobile) await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    try {
      await openProject(page);
      // the note: drawn as Markdown, without its own heading and Updated line, who and when on its last line
      await page.waitFor(`${card}.querySelector(".md h2")`, "the note drawn as Markdown");
      const seen = await page.eval<any>(`({ text: ${card}.innerText, meta: ${card}.querySelector(".lo-meta")?.textContent ?? "", over: document.documentElement.scrollWidth - innerWidth,
        label: ${card}.querySelector(".sec .label").getBoundingClientRect().top, textEnd: ${card}.querySelector(".lo-text").getBoundingClientRect().bottom, edit: (() => { const r = ${button("Edit", card)}.getBoundingClientRect(); return { top: r.top, height: r.height }; })(), metaTop: ${card}.querySelector(".lo-meta").getBoundingClientRect().top })`);
      assert.match(seen.meta, /^Updated .* by Mira$/, "the Updated line starts with its words, not a dot");
      assert.ok(seen.metaTop >= seen.textEnd, "a line of its own under the note");
      assert.ok(seen.text.includes("Walls and roof are framed") && seen.text.includes("Hinge side for the door"));
      assert.ok(!seen.text.includes("# Where we left off: Garden Shed") && !seen.text.includes("2:10 PM by Mira"), "its own heading and stamp aren't repeated");
      assert.ok(seen.over <= 0, `no sideways scroll (${seen.over})`);
      if (mobile) {
        assert.ok(Math.abs(seen.edit.top + seen.edit.height / 2 - seen.label) < 30, `the label and Edit on one row (${JSON.stringify(seen)})`);
        await tapTargets(page, "note");
      }
      if (!mobile) assert.equal(await page.eval<boolean>(`!!${card}.querySelector(".lo-clamped")`), false, "a short note isn't clamped");
      await noPictures(page, "note");
      await noCodeTalk(page, "note");
      await shot(page, `${name}-1-note`);

      // a long note: clamped with a fade, one quiet button
      writeFileSync(NOTE(), LONG);
      await openProject(page);
      await page.waitFor(`${card}.querySelector(".lo-clamped")`, "the long note clamped");
      assert.ok(await page.eval<number>(`${card}.querySelector(".lo-clamped").getBoundingClientRect().height`) <= 261);
      await page.click(button("Show full note", card), "Show full note");
      await page.waitFor(`!${card}.querySelector(".lo-clamped") && ${button("Show less", card)}`, "the whole note");
      writeFileSync(NOTE(), SAMPLE);
      await openProject(page);
      await page.waitFor(`${card}.querySelector(".md h2")`, "the note again");

      // editing: the whole file; while a save is out the editor and its buttons are locked
      await page.click(button("Edit", card), "Edit");
      await page.waitFor(`${card}.querySelector("textarea")`, "the editor");
      assert.ok((await page.eval<string>(`${card}.querySelector("textarea").value`)).startsWith("# Where we left off: Garden Shed\nUpdated"), "the whole file, to edit");
      assert.ok((await page.eval<string>(`${card}.innerText`)).includes("Keep the ## headings: your agent reads this when a chat starts."));
      await page.fill(`${card}.querySelector("textarea")`, SAMPLE.replace("- Order the siding once the door is in", "- Order the siding once the door is in\n- Paint the trim before the rains"));
      if (mobile) await tapTargets(page, "editing");
      await shot(page, `${name}-2-editing`);

      // the file changes meanwhile (the agent updated it): Save writes nothing and shows both
      const theirs = SAMPLE.replace("Updated Dec 4, 2026, 2:10 PM by Mira", "Updated Dec 4, 2026, 2:40 PM by Mira").replace("- Hinge side for the door: waiting on Bruce\n", "");
      writeFileSync(NOTE(), theirs.replace("## Decided\n", "## Decided\n- Dec 4: door hinges on the left\n"));
      // (the save is held back a moment, to see the editor locked while it's out)
      await page.eval(`(() => { const f = window.fetch; window.fetch = (u, o) => (o?.method === "PUT" ? new Promise((r) => setTimeout(r, 700)).then(() => f(u, o)) : f(u, o)); })()`);
      await page.click(button("Save", card), "Save");
      await page.waitFor(`${card}.querySelector("textarea").disabled && [...${card}.querySelectorAll("button")].every((b) => b.disabled)`, "the editor locked while saving");
      await page.waitFor(`${card}.querySelector(".lo-clash")`, "the choice");
      assert.match(readFileSync(NOTE(), "utf8"), /door hinges on the left/, "nothing saved yet");
      const clash = await page.eval<any>(`({ text: ${card}.textContent, draft: ${card}.querySelector("textarea").value, buttons: [...${card}.querySelectorAll("button")].map((b) => b.textContent.trim()) })`);
      assert.ok(clash.text.includes("Mira updated this note") && clash.text.includes("while you were editing. Nothing was saved yet. Copy anything you want into your draft, or pick which version to keep."), clash.text);
      assert.ok(clash.text.includes("Mira's update") && clash.text.includes("Your draft") && clash.text.includes("door hinges on the left"));
      assert.deepEqual(clash.buttons, ["Save your draft", "Keep Mira's"], "no third button doing the same thing");
      assert.ok(clash.draft.startsWith("## Now") && !clash.draft.includes("Updated Dec"), "the draft starts at Now, like the other column");
      if (mobile) await tapTargets(page, "choice");
      await noPictures(page, "choice");
      await noCodeTalk(page, "choice");
      await shot(page, `${name}-3-changed-meanwhile`);
      await page.click(button("Save your draft", card), "Save your draft");
      await page.waitFor(`!${card}.querySelector("textarea") && ${card}.innerText.includes("Paint the trim")`, "saved");
      assert.match(readFileSync(NOTE(), "utf8"), /^# Where we left off: Garden Shed\nUpdated .* by Bruce\n[\s\S]*Paint the trim/, "the owner's version, stamped with the owner's name, its heading put back");

      // the empty state
      rmSync(NOTE());
      await openProject(page);
      await page.waitFor(`${card}.innerText.includes("No note yet")`, "the empty state");
      if (mobile) await tapTargets(page, "empty");
      await shot(page, `${name}-4-empty`);
      await page.click(button("Start the note", card), "Start the note");
      await page.waitFor(`${card}.querySelector("textarea")`, "the new note, open to write in");
      assert.ok(existsSync(NOTE()));
      writeFileSync(NOTE(), SAMPLE);

      // a project chat's header: the project chip opens the note, read-only, with the way to the project
      await page.goto(`${box.base}/?crew=chat&profile=default&session=${chat}`);
      await page.waitFor(`document.querySelector(".lo-open")`, "the project chip", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      assert.ok((await page.eval<string>(`document.querySelector(".lo-open").innerText`)).includes("Garden Shed"), "the chip is the project's");
      assert.equal(await page.eval<number>(`document.querySelectorAll(".studio-top .pj-chip").length`), 1, "one chip, not a chip and a button");
      await page.click(`document.querySelector(".lo-open")`, "the project chip");
      await page.waitFor(`document.querySelector(".lo-pop .md h2")`, "the note in the pop-up");
      const pop = await page.eval<any>(`(() => { const r = document.querySelector(".lo-pop").getBoundingClientRect(), head = document.querySelector(".studio-top").getBoundingClientRect(),
        close = document.querySelector(".lo-pop .lo-pop-head [aria-label=Close]")?.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, w: innerWidth, head: head.bottom, close: close && { top: close.top, right: close.right }, width: r.width,
          text: document.querySelector(".lo-pop").innerText, edit: !!document.querySelector(".lo-pop textarea") }; })()`);
      assert.ok(pop.left >= 0 && pop.right <= pop.w, `inside the screen (${pop.left}–${pop.right} of ${pop.w})`);
      assert.ok(pop.top >= pop.head, "below the chat's header, not across it");
      assert.ok(pop.close && pop.close.top - pop.top < 50 && pop.right - pop.close.right < 20, "Close at the top right");
      if (mobile) assert.ok(Math.abs(pop.left - 8) < 1 && Math.abs(pop.w - pop.right - 8) < 1, "8px from each side on a phone");
      else assert.ok(pop.width <= 420, `at most 420px wide (${pop.width})`);
      assert.ok(pop.text.includes("Walls and roof are framed") && pop.text.includes("Open Garden Shed") && !pop.edit, "the note, read-only, and the project link");
      assert.match(await page.eval<string>(`document.querySelector(".lo-pop-meta").innerText.trim()`), /^Updated /, "the pop-up's Updated line, a line of its own, starts with its words, not a dot");
      if (mobile) await tapTargets(page, "pop-up");
      await noPictures(page, "pop-up");
      await noCodeTalk(page, "opener");
      await shot(page, `${name}-5-chat-opener`);
    } finally { await page.close(); }
  });
}
