// Content keeps what the owner wrote, on screen as well as on the server: a video or an Instagram post with only words in
// it isn't "empty"; a slow or failed save never brings older words back, and nothing goes out (an export, a draft for the
// script, a revision, a copy) with older words than the ones on screen; a suggestion kept as a draft leaves the bulk
// pick; a new video gets the title and the folder that were picked. Built UI, real OS server, headless Chrome.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
// BWOS_TEST_DIST=<a folder vite built from this checkout>: use it (kept) instead of building again, as in ig-preview-browser
const KEEP_DIST = existsSync(join(process.env.BWOS_TEST_DIST ?? "", "index.html")) ? process.env.BWOS_TEST_DIST ?? "" : "";

let box: Box, srv: ChildProcess | undefined, dist = "", chrome: Browser | null = null, api: ReturnType<typeof client>, igDir = "";
const pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  if (KEEP_DIST) dist = KEEP_DIST;
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  igDir = join(box.dir, "nas", "instagram", "bruceworks");
  const second = join(box.dir, "nas", "second");
  mkdirSync(igDir, { recursive: true });
  for (const dir of [join(box.yt, "Shared Name"), join(second, "Shared Name")]) mkdirSync(dir, { recursive: true }); // one name, two places
  configure(box, (c) => {
    c.content.roots = [c.content.roots[0], { id: "yt2", name: "Second place", path: second },
      { id: "ig-bw", name: "Instagram · Bruce Works", path: igDir, platform: "instagram", brand: "bruceworks" }];
  });
  srv = await start(box, { BWOS_DIST: dist });
  api = client(box);
  chrome = await launch((found as { bin: string }).bin);
});
afterEach(async () => { for (const p of pages.splice(0)) await p.close().catch(() => {}); });
after(async () => {
  await chrome?.close();
  if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv);
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (dist && !KEEP_DIST) rm(dist);
  if (box) rm(box.dir);
});

const q = JSON.stringify;
const button = (text: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${q(text)} && !b.disabled)`;
const named = (label: string) => `document.querySelector('[aria-label=${q(label)}]')`;
const VIDEO_MENU = `document.querySelector(".p-head button[aria-label=More]")`, POST_MENU = `document.querySelector(".ig-post .page-head button[aria-label=More], .ig-head button[aria-label=More]")`;
// (the caption itself: a slide's own boxes come before it)
const CAPTION = `document.querySelector('.ig-side textarea[placeholder^="Hook first"]')`;
const item = (text: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.includes(${q(text)}))`;
const dialog = `[...document.querySelectorAll("dialog[open]")].at(-1)`;
const says = (words: string) => `document.body.textContent.includes(${q(words)})`;
// The line between the page and its server: a request matching something in __hold has its answer kept back until it's let
// go (it did reach the server); one matching __fail comes back failed (it never did). "METHOD path body", part of it.
const LINE = `(() => { const f = window.fetch.bind(window); window.__hold = []; window.__fail = []; window.__sent = []; window.__copied = null;
  const answer = (body, status) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  window.fetch = async (u, o) => {
    const line = (o?.method ?? "GET") + " " + String(u) + " " + (typeof o?.body === "string" ? o.body : ""), is = (list) => list.some((x) => line.includes(x));
    if (!line.startsWith("GET")) window.__sent.push(line);
    if (is(window.__fail)) return answer({ error: "made-up trouble" }, 500);
    const r = await f(u, o);
    while (is(window.__hold)) await new Promise((go) => setTimeout(go, 20));
    return r;
  };
  try { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } }); } catch {}
})()`;
/** Content open on one of its places, or on one video or post (its own tab). */
async function open(at: { mode?: string; tab?: { id: string; kind: string; payload: { id: string } } }) {
  const page = await chrome!.newPage({ width: 1440, height: 1000 });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const tab = at.tab ? { ...at.tab, view: "content", title: "Open" } : { id: "view:content", kind: "view", view: "content", title: "Content" };
  await page.init(`try { if (!sessionStorage.__set) { sessionStorage.__set = 1; localStorage.setItem("bwos.layout.v1", ${q(JSON.stringify({ view: "content", tabs: [tab], active: tab.id, contentMode: at.mode ?? "today" }))}); } } catch {}`);
  await page.init(LINE);
  await page.goto(`${box.base}/`);
  return page;
}
const video = (id: string) => open({ tab: { id: `project:${id}`, kind: "project", payload: { id } } });
const post = (id: string) => open({ tab: { id: `igpost:${id}`, kind: "igpost", payload: { id } } });
const until = async <T,>(what: string, get: () => Promise<T>, ok: (v: T) => boolean) => {
  let last: T | undefined;
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (ok(last = await get())) return last;
  throw new Error(`Waited for ${what}. Last: ${JSON.stringify(last)}`);
};

// ── A video or a post with only words in it ──
test("a video with only Notes, or only a next step, offers Archive; one with nothing offers Delete", { skip: SKIP }, async () => {
  const notes = (await api.post("/os/api/content", { title: "Only notes", fields: { notes: "The story about the ladder." } })).data;
  let page = await video(notes.id);
  await page.waitFor(VIDEO_MENU, "the video's menu", 30_000);
  await page.click(VIDEO_MENU);
  await page.waitFor(item("Archive"), "Archive in the menu");
  assert.equal(await page.eval(`!!(${item("Delete this empty video")})`), false, "it isn't called empty");

  const blank = (await api.post("/os/api/content", { title: "Nothing yet" })).data;
  page = await video(blank.id);
  await page.waitFor(VIDEO_MENU, "the video's menu", 30_000);
  await page.click(VIDEO_MENU);
  await page.waitFor(item("Delete this empty video"), "Delete for a really empty one");
  await page.press("Escape");
  // a next step typed a moment ago counts as soon as it's typed, saved or not
  await page.eval(`window.__fail.push("nextAction")`);
  await page.click(`[...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Details")`, "Details");
  const next = `[...document.querySelectorAll("label")].find((l) => l.textContent.startsWith("Next step"))?.querySelector("input")`;
  await page.waitFor(next, "Next step");
  await page.fill(next, "Call the shop");
  await page.click(VIDEO_MENU);
  await page.waitFor(item("Archive"), "Archive once there's a next step");
});

test("an Instagram post with only a caption is archived, never deleted, even when it was typed a moment ago", { skip: SKIP }, async () => {
  const p = (await api.post("/os/api/ig", { title: "Caption only", format: "carousel", rootId: "ig-bw" })).data;
  const page = await post(p.id);
  await page.waitFor(POST_MENU, "the post's menu", 30_000);
  await page.fill(CAPTION, "Words with no picture yet.", "the caption");
  await page.click(POST_MENU);
  await page.click(item("Delete or archive"), "Delete or archive");
  await page.waitFor(`${dialog}?.querySelector("h2")?.textContent.includes("Archive")`, "it asks to archive");
  await page.click(button("Archive", dialog), "Archive");
  const kept = await until("the post archived", async () => (await api.get(`/os/api/ig/${p.id}`)).data?.post, (x: any) => !!x?.archivedAt);
  assert.equal(kept.caption, "Words with no picture yet.");
});

// ── Instagram: a slow or failed save ──
test("Instagram: a caption typed while the status is still saving stays, and is the one saved", { skip: SKIP }, async () => {
  const p = (await api.post("/os/api/ig", { title: "Slow line", format: "carousel", caption: "Old words", rootId: "ig-bw" })).data;
  const page = await post(p.id), caption = CAPTION;
  await page.waitFor(caption, "the caption", 30_000);
  await page.eval(`window.__hold.push('"status"')`);
  await page.eval(`(() => { const s = ${named("Status")}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "ready"); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(`window.__sent.some((x) => x.includes('"status"'))`, "the status on its way");
  await page.fill(caption, "New words");
  await new Promise((r) => setTimeout(r, 1200)); // past the moment typing is saved
  assert.equal(await page.eval(`window.__sent.filter((x) => x.includes("New words")).length`), 0, "one save at a time: the caption waits for the status");
  await page.eval(`window.__hold.length = 0`);
  const got = await until("the caption saved", async () => (await api.get(`/os/api/ig/${p.id}`)).data.post, (x: any) => x.caption === "New words");
  assert.equal(got.status, "ready");
  await page.waitValue(`${named("Status")}.value`, "ready", "the status on screen");
  assert.equal(await page.eval(`${caption}.value`), "New words", "the status's answer didn't bring the older caption back");
});

test("Instagram: Export stops, and says so, when the caption couldn't be saved; it goes once it can", { skip: SKIP }, async () => {
  const p = (await api.post("/os/api/ig", { title: "Failed save", format: "image", caption: "Old words", rootId: "ig-bw" })).data;
  await api.put(`/os/api/ig/${p.id}`, { panels: [{ id: "a", kind: "slide", slide: { id: "sa", layout: "statement", ground: "night", label: "RULE", title: "ONE" } }] });
  const page = await post(p.id), caption = CAPTION;
  await page.waitFor(caption, "the caption", 30_000);
  await page.eval(`window.__fail.push('"caption"')`);
  await page.fill(caption, "New words");
  await page.click(button("Export for posting"), "Export");
  await page.waitFor(says("nothing was exported"), "a plain sentence");
  assert.equal(await page.eval(`window.__sent.some((x) => x.includes("/export"))`), false, "no export left the page");
  assert.equal(await page.eval(`${caption}.value`), "New words");
  await page.eval(`window.__fail.length = 0`);
  await page.click(button("Export for posting"), "Export again");
  const file = join(igDir, p.folder, "03-export", "caption.txt");
  await until("the export", async () => existsSync(file) && readFileSync(file, "utf8"), (x) => x === "New words\n");
});

// ── X: the bulk pick ──
test("X: a suggestion kept as a draft leaves the pick, so dismissing the rest leaves it alone", { skip: SKIP }, async () => {
  const suggest = (body: string) => fetch(`${box.base}/os/api/agent/content/x`, { method: "POST", body: JSON.stringify({ body }), headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" } }).then((r) => r.json());
  const keep = await suggest("Keep this one"), drop = await suggest("Drop this one"), third = await suggest("Not picked");
  const page = await open({ mode: "x" });
  const card = (body: string) => `[...document.querySelectorAll(".xd")].find((c) => c.querySelector("textarea")?.value === ${q(body)})`;
  await page.waitFor(button("Select"), "Select", 30_000);
  await page.click(button("Select"));
  for (const body of ["Keep this one", "Drop this one"]) await page.click(`(${card(body)})?.querySelector("input[type=checkbox]")`, body);
  await page.waitFor(says("2 selected"), "both picked");
  await page.click(`(${card("Keep this one")})?.querySelector("button[aria-label=More]")`, "its menu");
  await page.click(item("Keep as a draft"), "Keep as a draft");
  await page.waitFor(says("1 selected"), "the kept one out of the pick");
  await page.click(button("Dismiss"), "Dismiss the picked");
  await page.waitFor(`${dialog}?.querySelector("h2")?.textContent.includes("Dismiss 1 suggestion?")`, "it says one");
  await page.click(button("Dismiss", dialog), "yes");
  const state = async () => Object.fromEntries((await api.get("/os/api/content/x?dismissed=1")).data.drafts.map((x: any) => [x.id, x.state]));
  const now = await until("the dismissal", state, (s) => s[drop.id] === "dismissed");
  assert.deepEqual([now[keep.id], now[third.id]], ["draft", "suggested"]);
});

// ── Talk It Out: what's on screen is what goes ──
let takes = 0;
/** A video with one finished take, its versions written straight into the OS's own database (no Whisper, no helper). */
async function talk(drafts: string[]) {
  const n = ++takes, p = (await api.post("/os/api/content", { title: `Talk ${n}`, folder: { mode: "create", rootId: "yt" } })).data;
  const db = new DatabaseSync(join(box.dir, "data", "content.sqlite")), t = new Date().toISOString();
  db.exec("pragma busy_timeout = 5000");
  db.prepare("insert into takes (id, project_id, asset_id, title, state, transcript, by, created_at, updated_at) values (?,?,?,?, 'ready', 'What I said.', 'bruce', ?, ?)").run(`take${n}`, p.id, `gone${n}`, "A take", t, t);
  drafts.forEach((draft, i) => db.prepare("insert into take_versions (id, take_id, n, state, draft, talking_points, cuts, cautions, created_at) values (?,?,?, 'done', ?, '[]', '[]', '[]', ?)").run(`take${n}v${i + 1}`, `take${n}`, i + 1, draft, t));
  db.close();
  const page = await video(p.id);
  await page.waitFor(`document.querySelector("[role=tab]")`, "the video's tabs", 30_000);
  await page.click(`[...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Talk It Out")`, "Talk It Out");
  await page.waitFor(named("Draft"), "the draft");
  return { page, p, versions: async () => (await api.get(`/os/api/content/takes/take${n}`)).data.versions as any[], sent: async () => (await api.get(`/os/api/content/${p.id}`)).data.drafts.map((x: any) => x.body) as string[] };
}
const draft = named("Draft"), send = button("Send to Script for review");

test("Talk It Out: Send to Script and Copy take the words on screen, not the ones saved earlier", { skip: SKIP }, async () => {
  const { page, sent } = await talk(["The first draft."]);
  await page.fill(draft, "My own words.");
  await page.click(named("Copy the draft"), "Copy");
  await page.waitValue("window.__copied", "My own words.", "the copied words");
  await page.fill(draft, "My own words, once more.");
  await page.click(send, "Send to Script");
  assert.deepEqual(await until("the draft in Script", sent, (x) => x.length > 0), ["My own words, once more."]);
});

test("Talk It Out: a save that fails says so, sends nothing and revises nothing, and goes through on Try again", { skip: SKIP }, async () => {
  const { page, sent, versions } = await talk(["The first draft."]);
  await page.eval(`window.__fail.push("editedDraft")`);
  await page.fill(draft, "Not saved yet.");
  await page.waitFor(`document.querySelector(".take-draft [role=alert]")`, "it says it isn't saved");
  await page.click(send, "Send to Script");
  await page.waitFor(says("nothing was sent"), "why it wasn't sent");
  await page.waitFor(button("Revise"), "Revise");
  await page.click(button("Revise"));
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(await sent(), []);
  assert.equal((await versions()).length, 1, "no revision of older words");
  assert.equal(await page.eval(`!!document.querySelector(".take-draft [role=alert]") && ${draft}.value`), "Not saved yet.", "still there, still marked unsaved");
  await page.eval(`window.__fail.length = 0`);
  await page.click(button("Try again", `document.querySelector(".take-draft")`), "Try again");
  // (the alert goes as the saving starts, a moment before the words are in)
  await page.waitFor(`!document.querySelector(".take-draft [role=alert]")`, "no alert");
  await until("the words saved", versions, (v) => v[0].editedDraft === "Not saved yet.");
});

test("Talk It Out: switching versions saves the words first, and typing in the other one doesn't lose them", { skip: SKIP }, async () => {
  const { page, versions } = await talk(["The first draft.", "The second draft."]);
  const to = async (n: number) => { await page.click(`document.querySelector(".take-draft .sec [aria-haspopup=menu], .take-draft [aria-haspopup=menu]")`, "Versions"); await page.click(item(`Version ${n}`), `Version ${n}`); };
  await page.waitValue(`${draft}.value`, "The second draft.", "the newest version");
  await page.fill(draft, "Second, by me.");
  await to(1);
  await page.waitValue(`${draft}.value`, "The first draft.", "version 1");
  await page.fill(draft, "First, by me.");
  await until("both saved", versions, (v) => v[0].editedDraft === "First, by me." && v[1].editedDraft === "Second, by me.");
  await to(2);
  await page.waitValue(`${draft}.value`, "Second, by me.", "version 2 as it was left");
});

// ── A new video ──
test("a saved idea made into a video takes the title typed in the dialog", { skip: SKIP }, async () => {
  const idea = (await api.post("/os/api/content/ideas", { title: "Rough idea name", note: "Why it matters" })).data;
  const page = await open({ mode: "ideas" });
  await page.waitFor(`[...document.querySelectorAll("[role=tab]")].some((b) => b.textContent.trim() === "Saved")`, "the Saved tab", 30_000);
  await page.click(`[...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Saved")`, "Saved");
  const more = `[...document.querySelectorAll(".note-card")].find((c) => c.textContent.includes("Why it matters"))?.querySelector("button[aria-label=More]")`;
  await page.waitFor(more, "the idea");
  await page.click(more, "its menu");
  await page.click(item("Make a video from this"), "Make a video from this");
  const title = `${dialog}?.querySelector("input.input")`;
  await page.waitFor(title, "the dialog");
  await page.fill(title, "The name I want");
  await page.waitValue(`(${button("Create project", dialog)}).disabled`, false, "Create, once the storage places are read");
  await page.click(button("Create project", dialog), "Create project");
  const made = await until("the video", async () => (await api.get("/os/api/content")).data.projects.find((p: any) => p.fields.topic === "Why it matters"), Boolean);
  assert.equal(made.title, "The name I want");
  assert.match(made.folder, /name I want/i, "and so does its folder");
  assert.equal((await api.get("/os/api/content/ideas")).data.find((x: any) => x.id === idea.id)?.projectId, made.id);
});

test("changing the storage place drops the picked folder, and a slow answer never lists the other place's folders", { skip: SKIP }, async () => {
  const page = await open({ mode: "youtube" });
  await page.waitFor(`document.querySelector(".page")`, "YouTube", 30_000);
  await page.waitFor(`(() => { if (document.querySelector("dialog[open]")) return true; window.dispatchEvent(new Event("bwos:new-project")); return false; })()`, "the New Video Project dialog");
  // (it can't be picked until the storage places are read)
  const existing = `[...document.querySelectorAll("dialog[open] label")].find((l) => l.textContent.includes("Use an existing folder"))?.querySelector("input")`;
  await page.waitValue(`(${existing})?.disabled`, false, "Use an existing folder, once the storage places are read");
  await page.click(existing, "Use an existing folder");
  const folder = `[...document.querySelectorAll("dialog[open] [role=option]")].find((b) => b.textContent.includes("Shared Name"))`, create = `[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent.trim() === "Create project")`;
  const place = (id: string) => page.eval(`(() => { const s = document.querySelector("dialog[open] select"); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${q(id)}); s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(folder, "the folder");
  await page.click(folder);
  await page.waitValue(`(${create}).disabled`, false, "a folder picked");
  await place("yt2");
  await page.waitValue(`(${create}).disabled`, true, "no folder picked in the new place");
  await page.waitFor(folder, "the other place's folder of that name");
  assert.equal(await page.eval(`(${folder}).getAttribute("aria-selected")`), "false");
  // the first place answers late, after the second one was chosen: its folders stay out of the second one's list
  await api.post("/os/api/content", { title: "Uses it", folder: { mode: "link", rootId: "yt2", folder: "Shared Name" } });
  await page.eval(`window.__hold.push("/roots/yt/folders")`);
  await place("yt");
  await place("yt2");
  const none = `document.querySelector("dialog[open]").textContent.includes("already belongs to a video")`;
  await page.waitFor(none, "the second place's list (its one folder is taken)");
  await page.eval(`window.__hold.length = 0`);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await page.eval(none), true, "still the second place's list");
});
