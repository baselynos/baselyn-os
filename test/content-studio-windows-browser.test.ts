// Content and Studio: what a helper gets is said beside the button that sends it; a note's own buttons come up for a mouse
// and for Tab; a window that has words in it asks before it closes, says its own errors and can always be closed again;
// menus show in a board's full screen; and the Edit Bay's Stretch takes the frame that's on when it's picked. Built UI,
// real OS server, headless Chrome (what a helper or the GPU would answer is made up in the page: nothing is sent).
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demoMotion, demoSongs, demoStudio } from "../src/lib/demo-library.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
// BWOS_TEST_DIST=<a folder vite built from this checkout>: use it (kept) instead of building again, as in ig-preview-browser
const KEEP_DIST = existsSync(join(process.env.BWOS_TEST_DIST ?? "", "index.html")) ? process.env.BWOS_TEST_DIST ?? "" : "";

let box: Box, srv: ChildProcess | undefined, dist = "", chrome: Browser | null = null, api: ReturnType<typeof client>;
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
const starts = (text: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${q(text)}) && !b.disabled)`;
const named = (label: string, inside = "document") => `${inside}.querySelector('[aria-label=${q(label)}]')`;
const tab = (text: string) => `[...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim().startsWith(${q(text)}))`;
const item = (text: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.includes(${q(text)}))`;
const dialog = `[...document.querySelectorAll("dialog[open]")].at(-1)`;
const heading = `${dialog}?.querySelector("h2")?.textContent ?? null`;
const field = (label: string) => `[...${dialog}.querySelectorAll("label")].find((l) => l.textContent.startsWith(${q(label)}))?.querySelector("input, textarea")`;
const says = (words: string) => `document.body.textContent.includes(${q(words)})`;
const opacity = (el: string) => `Number(getComputedStyle(${el}).opacity)`;
/** The middle of what an expression finds is really on top there (not under another layer, not outside the full screen). */
const seen = (el: string) => `(() => { const e = ${el}; if (!e) return false; const r = e.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!t && e.contains(t); })()`;

// What the page asks: __fake answers a GET (its path) without the server; __fail makes a "METHOD path" fail.
const LINE = (fake: Record<string, unknown>) => `(() => { const f = window.fetch.bind(window); window.__fail = []; window.__sent = []; window.__fake = ${JSON.stringify(fake)};
  const answer = (body, status) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  window.fetch = async (u, o) => {
    const method = o?.method ?? "GET", path = new URL(String(u), location.href).pathname, line = method + " " + path;
    if (method !== "GET") window.__sent.push(line);
    if (window.__fail.some((x) => line.includes(x))) return answer({ error: "made-up trouble" }, 500);
    if (method === "GET" && path in window.__fake) return answer(window.__fake[path], 200);
    return f(u, o);
  };
})()`;
const HELPERS = [{ id: "claude", name: "Claude", note: "" }, { id: "codex", name: "Codex", note: "" }];
async function open(layout: Record<string, unknown>, o: { fake?: Record<string, unknown>; keep?: Record<string, string>; phone?: boolean } = {}) {
  const page = o.phone ? await chrome!.newPage({ width: 390, height: 844 }, { mobile: true }) : await chrome!.newPage({ width: 1440, height: 1000 });
  if (o.phone) await page.touchOnly();
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  const view = String(layout.view), own = { id: `view:${view}`, kind: "view", view, title: view };
  const stored = { "bwos.layout.v1": JSON.stringify({ tabs: [own], active: own.id, ...layout }), ...o.keep };
  await page.init(`try { if (!sessionStorage.__set) { sessionStorage.__set = 1; for (const [k, v] of Object.entries(${q(stored)})) localStorage.setItem(k, v); } } catch {}`);
  await page.init(LINE({ "/os/api/thinkers": HELPERS, ...o.fake }));
  await page.goto(`${box.base}/`);
  return page;
}
const content = (mode: string, o?: Parameters<typeof open>[1]) => open({ view: "content", contentMode: mode }, o);
const studio = (studioMode: string, o?: Parameters<typeof open>[1]) => open({ view: "studio", studioMode, motionJob: studioMode === "bay" ? "de000001" : null }, o);
const video = (id: string) => { const t = { id: `project:${id}`, kind: "project", view: "content", title: "Open", payload: { id } }; return open({ view: "content", tabs: [t], active: t.id }); };
const outside = (page: Page) => page.clickAt(4, 500); // the dark area at the left
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

// ── Who gets what, before it's sent ──
test("X: Suggest says recent and turned-down posts go along, with every source unticked too", { skip: SKIP }, async () => {
  const page = await content("x", { keep: { "bwos.x.src": JSON.stringify({ digest: false, ideas: false, projects: false }) } });
  await page.waitFor(starts("Suggest"), "Suggest", 30_000);
  await page.click(starts("Suggest"));
  const line = `[...document.querySelectorAll(".popover .field-hint")].find((x) => x.textContent.includes("recent posts go along too"))`;
  await page.waitFor(line, "the line");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".popover input[type=checkbox]")].map((x) => x.checked)`), [false, false, false]);
  assert.match(await page.eval(`${line}.textContent`), /and the ones you turned down/);
  assert.ok(await page.eval(`${line}.getClientRects().length > 0 && !${line}.closest(".help")`), "on screen, not in the help");
});

test("Images: the line under the bar names who Enhance or Describe sends to, and how many pictures", { skip: SKIP }, async () => {
  const page = await studio("generate", { fake: { "/os/api/studio": { ...demoStudio(), enhancers: HELPERS } }, keep: { "bwos.studio.enhanceVia": "claude" } });
  const line = `document.querySelector(".composer .bar-note")?.textContent ?? null`, prompt = named("Prompt");
  await page.waitValue(line, "Enhance sends your words to Claude.", "with nothing picked", 30_000);
  const drop = (path: string) => page.eval(`(() => { const t = new DataTransfer(); t.setData("text/asset", ${q(path)}); document.querySelector(".composer").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: t })); })()`);
  await drop("Inbox/one.png");
  await page.waitValue(line, "Describe sends 1 picture to Claude.", "one reference, no words");
  await drop("Inbox/two.png");
  await page.waitValue(line, "Describe sends 2 pictures to Claude.", "two references");
  await page.fill(prompt, "On a beach");
  await page.waitValue(line, "Enhance sends your words and 2 pictures to Claude.", "words and references");
});

test("Songs: Write lyrics says who gets what, and what it replaces", { skip: SKIP }, async () => {
  const songs = demoSongs();
  const page = await studio("songs", { fake: { "/os/api/studio/songs": { ...songs, jobs: [] } }, keep: { "bwos.songs.mode": "custom", "bwos.songs.via": "claude" } });
  const line = `document.querySelector(".maker .bar-note")?.textContent ?? null`;
  await page.waitValue(line, "Write lyrics sends your style line to Claude.", "nothing written yet", 30_000);
  await page.fill(named("Style"), "warm folk");
  await page.waitValue(line, "Write lyrics sends your style line to Claude, and replaces your style.", "a style");
  await page.fill(named("Lyrics"), "[Verse]\nMy own line");
  await page.waitValue(line, "Write lyrics sends your style line to Claude, and replaces your style and lyrics.", "lyrics of his own");
  await page.fill(named("Style"), "");
  await page.click(`[...document.querySelectorAll(".songs-mode button")].find((b) => b.textContent.trim() === "Describe it")`, "Describe it");
  await page.waitValue(line, null, "Describe it has its own line");
  await page.fill(named("Describe the song"), "A song about a ladder");
  await page.click(`[...document.querySelectorAll(".songs-mode button")].find((b) => b.textContent.trim() === "Write it")`, "Write it");
  await page.waitValue(line, "Write lyrics sends what you wrote in Describe it to Claude, and replaces your lyrics.", "the description goes when there's no style");
});

// ── Downloads ──
const step = { state: "done", error: null, at: null };
const download = (o: Record<string, unknown>) => ({
  id: "y1", url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", videoId: "aaaaaaaaaaa", saveTo: "YouTube", via: "claude", model: "haiku", state: "done", stage: null, progress: 1, bytes: null, total: null, speed: null, eta: null,
  title: "How to hang a door", channel: "A Carpenter", channelUrl: null, duration: 300, uploadDate: null, folder: "YouTube/door", files: {}, error: null, createdAt: new Date().toISOString(), endedAt: new Date().toISOString(),
  transcript: { ...step, source: "captions", model: null, note: null }, tags: { ...step, value: { topics: ["doors"], format: "tutorial", tone: "calm", why_useful: "", confidence: 1 }, by: "claude" }, ...o,
});
const YT_STATUS = { ytdlp: { installed: true, version: "1", error: null, path: "", ageDays: 1 }, jsRuntime: "", ffmpeg: true, whisper: true, saveTo: "YouTube", caps: { minutes: 180, gb: 8, height: 1080 }, helpers: HELPERS, defaultHelper: { via: "claude", model: "haiku" } };
test("Downloads: who tags it is named with what they get, a pasted link survives another tab, and a failed step is on the closed row", { skip: SKIP }, async () => {
  const jobs = [download({ tags: { state: "failed", error: "it stopped answering", at: null, value: null, by: null } }),
    download({ id: "y2", videoId: "bbbbbbbbbbb", title: "Paint a wall", transcript: { state: "failed", error: "no sound", at: null, source: null, model: null, note: null } }), download({ id: "y3", videoId: "ccccccccccc", title: "All good" })];
  const page = await content("ideas", { fake: { "/os/api/youtube/status": YT_STATUS, "/os/api/youtube/jobs": jobs }, keep: { "bwos.yt.via": "codex", "bwos.ideas.tab": "downloads" } });
  await page.waitValue(`document.querySelector(".yt-sends")?.textContent ?? null`, "To tag it, Codex gets its title, channel, description and the start of its transcript.", "who gets it", 30_000);

  await page.fill(named("YouTube link"), "https://youtu.be/ddddddddddd");
  await page.click(tab("Saved"), "Saved");
  await page.waitFor(`!${named("YouTube link")}`, "the other tab");
  await page.click(tab("Downloads"), "Downloads");
  await page.waitValue(`${named("YouTube link")}?.value`, "https://youtu.be/ddddddddddd", "the link still there");

  const row = (title: string) => `[...document.querySelectorAll(".yt-done")].find((r) => r.textContent.includes(${q(title)}))`;
  const fails = (title: string) => page.eval(`[...${row(title)}.querySelectorAll(".yt-fail")].map((p) => p.textContent)`);
  assert.equal(await page.eval(`document.querySelectorAll(".yt-open[aria-expanded=true]").length`), 0, "every row closed");
  assert.deepEqual(await fails("How to hang a door"), ["Tags didn't work. Try again"]);
  assert.deepEqual(await fails("Paint a wall"), ["No transcript yet. Try again"]);
  assert.deepEqual(await fails("All good"), []);
  await page.click(`${row("Paint a wall")}.querySelector(".yt-open")`, "open it");
  assert.deepEqual(await fails("Paint a wall"), ["No transcript yet: no sound Try again"], "why, once it's open");
  await page.click(`${row("How to hang a door")}.querySelector(".yt-fail .link-btn")`, "Try again");
  await page.waitFor(`window.__sent.includes("POST /os/api/youtube/jobs/y1/retry")`, "the step tried again");
});

// ── A note's own buttons ──
test("a script note's and an Edit Bay note's buttons come up on hover and for Tab", { skip: SKIP }, async () => {
  const p = (await api.post("/os/api/content", { title: "Noted", folder: { mode: "create", rootId: "yt" } })).data;
  const text = "Open the door slowly.\n", at = (await api.get(`/os/api/content/${p.id}`)).data.script.sha;
  const sha = (await api.put(`/os/api/content/${p.id}/script`, { text, baseSha: at })).data.sha;
  assert.equal((await api.post(`/os/api/content/${p.id}/comments`, { start: 0, end: 4, body: "Close-up of the hand", assetIds: [], baseSha: sha })).status, 200);
  const page = await video(p.id);
  const note = `[...document.querySelectorAll(".note")].find((n) => n.textContent.includes("Close-up of the hand"))`, acts = `${note}.querySelector(".row-acts")`;
  await page.waitFor(note, "the note", 30_000);
  assert.equal(await page.eval(opacity(acts)), 0, "out of the way until then");
  await page.hover(note);
  await page.waitValue(opacity(acts), 1, "its buttons under the mouse");
  await outside(page); await page.hover(`document.querySelector("h1, .p-name")`);
  await page.waitValue(opacity(acts), 0, "gone again");
  await page.eval(`${acts}.querySelector("button").focus()`);
  await page.waitValue(opacity(acts), 1, "its buttons for the keyboard");

  const bay = await studio("bay", { fake: { "/os/api/studio/motion": film() } });
  const one = `document.querySelector(".bay-note.open")`, its = `${one}.querySelector(".row-acts")`;
  await bay.waitFor(one, "the open note", 30_000);
  assert.equal(await bay.eval(opacity(its)), 0);
  await bay.hover(one);
  await bay.waitValue(opacity(its), 1, "Edit and Remove under the mouse");
});

/** One rendered film with an open note, so the Edit Bay shows its video (the test stands in for the video's own clock). */
function film() {
  const m = demoMotion(), j = m.jobs[0], run = j.runs.find((r) => r.status === "done" && r.file)!;
  return { ...m, jobs: [{ ...j, runs: [{ ...run, n: 1, preview: null }], notes: j.notes.filter((x) => x.status === "open").map((x) => ({ ...x, n: 1, picture: null })) }] };
}
test("the Edit Bay's Stretch starts and ends at the frame that's on when it's picked, not when its menu opened", { skip: SKIP }, async () => {
  const page = await studio("bay", { fake: { "/os/api/studio/motion": film() } });
  await page.waitFor(`document.querySelector(".bay-stage video, .bay video, video")`, "the film", 30_000);
  // the video's own clock, moved by hand: 30 frames a second
  await page.eval(`(() => { const v = window.__v = document.querySelector("video"); let t = 0; Object.defineProperty(v, "currentTime", { configurable: true, get: () => t, set: (x) => { t = x; } }); v.dispatchEvent(new Event("loadedmetadata")); })()`);
  const to = async (frame: number) => { await page.eval(`(() => { window.__v.currentTime = ${(frame + 0.5) / 30}; window.__v.dispatchEvent(new Event("seeked")); })()`); await page.waitValue(`document.querySelector(".bay-time").title.split(" ")[1]`, String(frame), `frame ${frame}`); };
  const stretch = `[...document.querySelectorAll(".bay-transport button")].find((b) => (b.getAttribute("aria-label") ?? b.title ?? "").startsWith("A stretch"))`;
  await to(30);
  await page.click(stretch, "Stretch");
  await page.waitFor(item("Start it here"), "its menu");
  await to(90); // it plays on while the menu is open
  await page.click(item("Start it here"));
  await page.waitFor(`${stretch}.textContent.includes("0:03.00")`, "from frame 90, 3 seconds in");
  await page.click(stretch, "Stretch");
  await page.waitFor(item("End it here"), "its menu");
  await to(150);
  await page.click(item("End it here"));
  await page.waitValue(`${stretch}.textContent.trim()`, "0:03.00 to 0:05.00", "the stretch");
});

// ── Windows with words in them ──
async function composer(o?: Parameters<typeof open>[1]) {
  const page = await content("x", o);
  await page.waitFor(button("New post"), "New post", 30_000);
  await page.click(button("New post"));
  await page.waitValue(heading, "New Post", "the window");
  return page;
}
const SOURCE = "Where the idea came from", ASK = "Throw this away?";
test("X: a post with only its source link in it isn't thrown away by any way out", { skip: SKIP }, async () => {
  const page = await composer();
  await page.press("Escape"); // nothing written: it just closes
  await page.waitValue(heading, null, "an empty one closed");
  await page.click(button("New post"));
  await page.fill(field(SOURCE), "https://example.com/a");
  await outside(page); await settle();
  assert.equal(await page.eval(heading), "New Post", "a press beside it does nothing");
  for (const way of ["Escape", "the X", "Escape twice"]) {
    if (way === "the X") await page.click(named("Close", dialog)); else await page.press("Escape");
    await page.waitValue(heading, ASK, `${way} asks`);
    if (way === "Escape twice") { await page.press("Escape"); await page.waitValue(heading, "New Post", "the question put away"); await page.press("Escape"); await page.waitValue(heading, ASK, "asked again"); }
    await page.click(button("Keep writing", dialog));
    await page.waitValue(heading, "New Post", "back in it");
    assert.equal(await page.eval(`${field(SOURCE)}.value`), "https://example.com/a", `kept after ${way}`);
  }
  await page.click(named("Close", dialog));
  await page.waitValue(heading, ASK, "asked");
  await page.click(button("Throw it away", dialog));
  await page.waitValue(heading, null, "closed on his word");
});

test("X on a phone: a swipe down on a written post asks too", { skip: SKIP }, async () => {
  const page = await composer({ phone: true });
  await page.fill(field("The post"), "Half a thought");
  const top = await page.eval<number>(`${dialog}.getBoundingClientRect().top`);
  await page.swipe([195, top + 14], [195, top + 260]);
  await page.waitValue(heading, ASK, "the question");
  await page.click(button("Keep writing", dialog));
  await page.waitValue(heading, "New Post", "back in it");
  assert.equal(await page.eval(`${field("The post")}.value`), "Half a thought");
});

test("X: a save that fails says so inside the window, and the words stay", { skip: SKIP }, async () => {
  const page = await composer();
  await page.fill(field("The post"), "A post worth keeping");
  await page.eval(`window.__fail.push("POST /os/api/content/x")`);
  await page.click(button("Save draft", dialog));
  const error = `${dialog}.querySelector("[role=alert]")`;
  await page.waitValue(`${error}?.textContent ?? null`, "made-up trouble", "the error in the window");
  assert.ok(await page.eval(seen(error)), "on top, not behind the window");
  assert.equal(await page.eval(`${field("The post")}.value`), "A post worth keeping");
  await page.eval(`window.__fail.length = 0`);
  await page.click(button("Save draft", dialog));
  await page.waitValue(heading, null, "saved");
});

test("Slides: an upload that's refused lets go of the window, says why, and Try again puts the file in", { skip: SKIP }, async () => {
  const p = (await api.post("/os/api/content", { title: "Deck", folder: { mode: "create", rootId: "yt" } })).data;
  const page = await video(p.id);
  await page.waitFor(tab("Slides"), "Slides", 30_000);
  await page.click(tab("Slides"));
  await page.waitFor(button("Import"), "Import");
  await page.click(button("Import"));
  await page.waitFor(`${dialog}?.querySelector("input[type=file]")`, "the importer");
  await page.waitFor(`!${dialog}.textContent.includes("Looking…")`, "its list");
  await page.eval(`window.__fail.push("POST /os/api/content/${p.id}/uploads")`);
  await page.eval(`(() => { const i = ${dialog}.querySelector("input[type=file]"), t = new DataTransfer(); t.items.add(new File(["# One\\n\\nTwo"], "notes.md", { type: "text/markdown" })); i.files = t.files; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await page.waitFor(`${dialog}.querySelector("[role=alert]")?.textContent.includes("wasn't uploaded: made-up trouble")`, "why, in the window");
  assert.equal(await page.eval(`${named("Close", dialog)}.disabled`), false, "and it can be closed");
  assert.equal(await page.eval(`!!${dialog}.querySelector("[role=status]")`), false, "no longer busy");
  await page.eval(`window.__fail.length = 0`);
  await page.click(button("Try again", dialog));
  await page.waitFor(`${dialog}.querySelector(".si-detail")?.textContent.includes("Just uploaded")`, "the file, ready to use", 20_000);
  assert.equal(await page.eval(`!!${dialog}.querySelector("[role=alert]")`), false);
  await page.press("Escape");
  await page.waitValue(heading, null, "closed");
});

// ── Boards in full screen ──
test("Boards: the board picker and the ⋯ menu show in the browser's full screen, and where it's refused", { skip: SKIP }, async () => {
  await api.post("/os/api/boards", { name: "Mood" });
  for (const refused of [false, true]) {
    const page = await content("boards");
    await page.waitFor(named("Full screen"), "the board's bar", 30_000);
    await page.front();
    if (refused) await page.eval(`Element.prototype.requestFullscreen = () => Promise.reject(new Error("no"))`);
    await page.mouse(named("Full screen"));
    await page.waitFor(`document.querySelector(".board-host.max")`, "the board filling the window");
    if (!refused) await page.waitFor(`document.fullscreenElement?.classList.contains("board-host")`, "the browser's full screen");
    await settle();
    for (const [menu, want] of [[`document.querySelector(".board-bar .tool-title button")`, "New board…"], [named("More", `document.querySelector(".board-bar")`), "Add pictures from the Library"]] as const) {
      await page.mouse(menu);
      await page.waitFor(item(want), `its menu (${want})`);
      await page.waitValue(seen(item(want)), true, `${want} on top${refused ? " without the full screen" : ""}`);
      await page.mouse(menu); // the button puts it away again
      await page.waitFor(`!document.querySelector(".ctx-menu")`, "put away");
    }
    if (!refused) await page.eval(`document.exitFullscreen()`);
  }
});

// ── Film ──
test("Film: a clip's pictures and words open from its card, a picture opens full screen over them, and it fits a phone", { skip: SKIP }, async () => {
  const pic = await sharp({ create: { width: 500, height: 960, channels: 3, background: "#8a6d3b" } }).jpeg().toBuffer();
  for (const name of ["where.jpg", "sees.jpg"]) writeFileSync(join(box.library, name), pic);
  const saved = (await api.post("/os/api/content/ideas", { title: "Clip 1: The Oven Door", note: "Say: Forty loaves.\nDo: Open the door slowly.\nLength: 10 seconds", tags: ["film", "shoot card"], pictures: ["where.jpg", "sees.jpg"] })).data;
  await api.post("/os/api/content/ideas", { title: "Clip 2: The Sign", note: "Do: One slow push in.", tags: ["film"] });
  assert.deepEqual(saved.pictures, ["where.jpg", "sees.jpg"]);
  for (const phone of [false, true]) {
    const page = await content("ideas", { phone }), shot = async (name: string) => { if (process.env.BWOS_SHOTS) { await settle(600); writeFileSync(join(process.env.BWOS_SHOTS, `film-${name}${phone ? "-phone" : ""}.png`), await page.shot()); } };
    await page.waitFor(tab("Film"), "the Film tab", 30_000);
    await page.click(tab("Film"), "Film");
    const cards = `[...document.querySelectorAll(".film-card")]`;
    await page.waitValue(`${cards}.map((c) => c.querySelector(".list-row-title").textContent).join("|")`, "Clip 1: The Oven Door|Clip 2: The Sign", "in the order to film them");
    await shot("list");
    await page.click(`${cards}[0]`, "the first clip");
    await page.waitValue(heading, "Clip 1: The Oven Door", "opened");
    assert.deepEqual(await page.eval(`[...${dialog}.querySelectorAll(".film-words")].map((x) => x.textContent)`), ["Forty loaves.", "Open the door slowly.", "10 seconds"]);
    await page.waitFor(`[...${dialog}.querySelectorAll(".film-pics img")].filter((i) => i.naturalWidth).length === 2`, "both pictures");
    await shot("clip");
    assert.ok(await page.eval(seen(`${dialog}.querySelector(".film-words")`)), "the words to say show without scrolling");
    assert.ok(await page.eval(`document.documentElement.scrollWidth <= innerWidth && ${dialog}.scrollWidth <= ${dialog}.clientWidth + 1`), "nothing sideways");
    await page.click(named("Picture 2 of 2", dialog), "a picture");
    await page.waitFor(`document.querySelectorAll("dialog[open]").length > 1 || document.querySelector(".mv, .media-viewer")`, "full screen");
    await page.press("Escape");
    await page.waitValue(heading, "Clip 1: The Oven Door", "only the picture closed");
  }
});
