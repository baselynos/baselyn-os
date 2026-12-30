// Voice mode in a real browser: the built UI on a real OS server (throwaway config and data) with a stand-in voice
// service that lists the real service's 85 voices, its numbers and its shortlist of 21 (test/fixtures/voice-tts-voices.json,
// from the test laptop 2026-11-07). Off (the default) adds nothing anywhere: no Read aloud on a Crew reply and no mic in the message box. Turned
// on in Settings → General, every reply gets Read aloud and the box a mic, and the voice list shows the shortlist (the owner's 21:
// Phonon first) by engine, each with its name, a one-line summary, a play button for its sample and a stats button for its
// numbers; the other 64 voices stay off it.
// Picking one keeps it for the person on the server. An OS with no voice service says so and can't turn it on.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_VOICE_SHOTS=<folder> saves
// screenshots of what it checks.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { SILENT } from "../src/lib/speech.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const VOICES = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "voice-tts-voices.json"), "utf8"));
const CLIP = Buffer.concat(Array(15).fill(Buffer.from(SILENT.split(",")[1], "base64"))); // a real MP3, ~2.5 s of silence
const calls: { url: string; body?: any }[] = [];
const SHOTS = process.env.BWOS_VOICE_SHOTS ?? "";
let tts: Server, box: Box, bare: Box, srv: ChildProcess, bareSrv: ChildProcess, dist = "", chrome: Browser | null = null;
let page: Page | null = null;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "voices"), join(dist, "voices"), { recursive: true });
  tts = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, device: "cuda", loaded: true }));
    if (req.url === "/voices") return void res.end(JSON.stringify(VOICES));
    if (req.url?.startsWith("/samples/")) {
      calls.push({ url: req.url });
      res.writeHead(200, { "content-type": "audio/mpeg" });
      return void res.end(CLIP);
    }
    let b = "";
    for await (const c of req) b += c;
    calls.push({ url: req.url!, body: JSON.parse(b) });
    res.writeHead(200, { "content-type": "audio/mpeg", "x-voice": "af_heart" });
    res.end(CLIP);
  });
  await new Promise<void>((r) => tts.listen(0, "127.0.0.1", () => r()));
  [box, bare] = await Promise.all([sandbox(), sandbox()]);
  [srv, bareSrv] = await Promise.all([
    start(box, { BWOS_DIST: dist, BWOS_SPEECH_URL: `http://127.0.0.1:${(tts.address() as any).port}` }),
    start(bare, { BWOS_DIST: dist }),
  ]);
  chrome = await launch((found as { bin: string }).bin, ["--autoplay-policy=no-user-gesture-required", "--mute-audio"]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  for (const s of [srv, bareSrv]) await step(async () => { if (s && s.exitCode === null && s.signalCode === null) await stop(s); });
  await step(() => { if (tts?.listening) tts.close(); });
  for (const dir of [dist, box?.dir, bare?.dir]) await step(() => dir && rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

/** A fresh tab on this OS, signed in, its browser storage holding only `prefs` (none: nothing saved). */
async function open(on: Box, link: string, prefs?: object, size = { width: 1280, height: 860 }) {
  await page?.close();
  page = await chrome!.newPage(size);
  await page.init(`try { if (!sessionStorage.getItem("t")) { localStorage.clear(); ${prefs ? `localStorage.setItem("bwos.prefs.v1", ${JSON.stringify(JSON.stringify(prefs))});` : ""} sessionStorage.setItem("t", "1"); } } catch {}`);
  await page.cookie({ name: "bwos", value: TOKEN, url: on.base });
  await page.goto(`${on.base}/?${link}`);
  await page.waitFor(`document.querySelector(".app .activity .act-btn")`, "the OS on screen");
  await page.settle();
  return page;
}
const shot = async (p: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, name), await p.shot()); };
const buttons = (p: Page, words: string) => p.eval<number>(`[...document.querySelectorAll("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent.trim()) === ${JSON.stringify(words)} && b.offsetParent !== null).length`);
const mics = (p: Page) => p.eval<number>(`document.querySelectorAll(".composer-bar button[aria-label='Dictate']").length`);
const voiceRow = `[...document.querySelectorAll(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === "Voice mode")`;
const rowOf = (name: string, engine: string) => `[...([...document.querySelectorAll(".vp-group")].find((g) => g.querySelector(".vp-engine").textContent === ${JSON.stringify(engine)})?.querySelectorAll(".vp-row") ?? [])].find((r) => r.querySelector(".vp-name").textContent === ${JSON.stringify(name)})`;
const CHAT = "demo&crew=chat&profile=default&session=demo-mira-1";

test("off (the default): a Crew reply has no Read aloud and the message box no mic", { skip: SKIP }, async () => {
  const p = await open(box, CHAT);
  await p.waitFor(`document.querySelectorAll(".crew-bubble").length > 0 && document.querySelector(".md")`, "the sample chat");
  await p.settle();
  assert.equal(await buttons(p, "Read aloud"), 0);
  assert.equal(await mics(p), 0);
  assert.equal(await p.eval(`!!document.querySelector(".crew-say")`), false);
});

test("on: every finished reply gets Read aloud and the box a mic; in demo mode nothing is spoken", { skip: SKIP }, async () => {
  const p = await open(box, CHAT, { voiceMode: "button" });
  await p.waitFor(`document.querySelectorAll(".crew-say button").length > 0`, "Read aloud under the replies");
  const replies = await p.eval<number>(`document.querySelectorAll(".crew-say").length`);
  assert.ok(replies >= 1);
  assert.equal(await buttons(p, "Read aloud"), replies);
  await p.waitFor(`document.querySelector(".composer-bar button[aria-label='Dictate']")`, "the mic in the message box");
  await shot(p, "1-crew-chat-voice-mode-on.png");
  const before = calls.length;
  await p.click(`[...document.querySelectorAll(".crew-say button")][0]`, "Read aloud");
  await p.waitFor(`[...document.querySelectorAll(".toast")].some((t) => /Couldn't read it aloud: Demo mode/.test(t.textContent))`, "demo mode's refusal");
  assert.equal(calls.length, before, "demo mode never reaches the voice service");
});

test("Settings: the shortlist by engine, Phonon first; play a sample, open a voice's stats, pick it for this person", { skip: SKIP }, async () => {
  const p = await open(box, "view=settings&section=voice");
  await p.waitFor(`${voiceRow}`, "the Voice mode row");
  await p.waitFor(`document.querySelector('[aria-label="Voice source"]')?.textContent.includes("Online · Your OS")`, "uses the voice service");
  await p.waitFor(`${voiceRow}.querySelector(".seg button.on")?.textContent === "Off"`, "Off picked");
  assert.equal(await p.eval(`!!document.querySelector(".vp")`), false, "nothing else shows while it's off");
  await p.click(`[...${voiceRow}.querySelectorAll(".seg button")].find((b) => b.textContent === "Button")`, "Button");
  await p.waitFor(`document.querySelectorAll(".vp-row").length > 0`, "the voice list");
  // the shortlist, in its order: Phonon's 12 (never sleeps), Kokoro's 6, Orpheus Tara on Q4, Chatterbox Turbo's and the
  // original's own voices; the full Orpheus (no room on the card) and the other 64 voices aren't on it
  const engines = await p.eval<string[]>(`[...document.querySelectorAll(".vp-engine")].map((e) => e.textContent)`);
  assert.deepEqual(engines, ["Phonon 31M (Gradium)", "Kokoro 82M", "Orpheus 3B, smaller (Q4)", "Chatterbox Turbo", "Chatterbox"]);
  const counts = await p.eval<string[]>(`[...document.querySelectorAll(".vp-count")].map((e) => e.textContent)`);
  assert.deepEqual(counts, ["12", "6", "1", "1", "1"], "Bruce's 21");
  await p.eval(`document.querySelectorAll(".vp-group").forEach((g) => { g.open = true; })`);
  await p.settle();
  const names = await p.eval<string[]>(`[...document.querySelectorAll(".vp-name")].map((e) => e.textContent)`);
  assert.deepEqual(names, ["Alfie", "Delia", "Easton", "Everly", "Freya", "Hadley", "Miles", "Pippa", "Toby", "Zoey", "Fennick the Young Elf", "The Snow Queen",
    "Heart", "Adam", "Fenrir", "Santa", "Isabella", "Lily", "Tara", "Turbo's own voice", "Chatterbox's own voice"]);
  const lines = await p.eval<string[]>(`[...document.querySelectorAll(".vp-line")].map((e) => e.textContent)`);
  assert.match(lines[0], /^always ready, starts talking in 0\.1 s$/, "Phonon never sleeps");
  assert.match(lines[1], /^always ready, starts talking in 0\.1 s$/);
  assert.match(lines[2], /^wakes in about 4 s on first use, then starts talking in 0\.3 s$/);
  await p.eval(`document.querySelectorAll(".vp-group").forEach((g, i) => { g.open = i < 2; })`);
  await p.settle();
  // the open group's rows: a name, its one line, a play button and a stats button, and nothing more
  assert.equal(await p.eval(`(${rowOf("Heart", "Kokoro 82M")}).querySelector(".vp-sum").textContent`), "fast");
  assert.equal(await p.eval(`(${rowOf("Heart", "Kokoro 82M")}).querySelectorAll("button").length`), 3);
  assert.equal(await p.eval(`!!(${rowOf("Heart", "Kokoro 82M")}).querySelector(".vp-pick[aria-pressed='true']")`), true, "Heart is the default");
  assert.equal(await p.eval(`(${rowOf("Heart", "Kokoro 82M")}).querySelector(".vp-who").textContent`), "American woman");
  await p.eval(`document.querySelector(".vp").scrollIntoView({ block: "start" })`);
  await p.settle();
  await shot(p, "2-settings-voice-list.png");

  // stats: the numbers behind the button
  await p.click(`(${rowOf("Heart", "Kokoro 82M")}).querySelector("[aria-label=\\"Heart's stats\\"]")`, "Heart's stats");
  await p.waitFor(`document.querySelector(".vp-stats")`, "Heart's stats open");
  const stats = await p.eval<string>(`document.querySelector(".vp-stats").textContent`);
  for (const words of ["Right now", "Ready", "Never sleeps", "Starts talking in 0.1 s", "× real time", "GB of the card's 16 GB", "Apache-2.0"]) assert.ok(stats.includes(words), `${words}: ${stats}`);
  await shot(p, "3-settings-voice-stats.png");
  await p.click(`(${rowOf("Heart", "Kokoro 82M")}).querySelector("[aria-label=\\"Heart's stats\\"]")`, "Heart's stats again");
  await p.waitFor(`!document.querySelector(".vp-stats")`, "the stats closed");

  // a sleeping engine's voice: Chatterbox Turbo's says how long it takes to wake
  await p.click(`[...document.querySelectorAll(".vp-group")].find((g) => g.querySelector(".vp-engine").textContent === "Chatterbox Turbo").querySelector("summary")`, "open Chatterbox Turbo");
  await p.waitFor(`(${rowOf("Turbo's own voice", "Chatterbox Turbo")})`, "Turbo's voices");
  assert.match(await p.eval<string>(`(${rowOf("Turbo's own voice", "Chatterbox Turbo")}).querySelector(".vp-sum").textContent`), /^wakes in ~1\d s$/);
  await p.eval(`(${rowOf("Turbo's own voice", "Chatterbox Turbo")}).scrollIntoView({ block: "center" })`);
  await p.click(`(${rowOf("Turbo's own voice", "Chatterbox Turbo")}).querySelector("[aria-label=\\"Turbo's own voice's stats\\"]")`, "Turbo's stats");
  await p.waitFor(`/About 1\\d s, the first time/.test(document.querySelector(".vp-stats")?.textContent ?? "")`, "its wake-up time");
  await p.settle();
  await shot(p, "5-settings-sleeping-voice-stats.png");
  await p.click(`(${rowOf("Turbo's own voice", "Chatterbox Turbo")}).querySelector("[aria-label=\\"Turbo's own voice's stats\\"]")`, "Turbo's stats again");

  // play a sample: through the OS, from the voice service, Stop while it plays, and it ends by itself
  await p.waitFor(`(${rowOf("Alfie", "Phonon 31M (Gradium)")})`, "Phonon's voices");
  const before = calls.length;
  await p.click(`(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector("[aria-label=\\"Play Alfie's sample\\"]")`, "Play Alfie");
  await p.waitFor(`!!(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector("[aria-label=\\"Stop Alfie's sample\\"]")`, "Stop while it plays", 10_000);
  for (const until = Date.now() + 10_000; calls.length === before && Date.now() < until;) await new Promise((r) => setTimeout(r, 50)); // (Stop shows while it loads)
  assert.deepEqual(calls.slice(before), [{ url: "/samples/ph_alfie.mp3" }]);
  await p.waitFor(`!!(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector("[aria-label=\\"Play Alfie's sample\\"]")`, "the sample finished", 15_000);

  // pick Alfie: kept on the server for this person, and the Voice row says so
  await p.click(`(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector(".vp-pick")`, "pick Alfie");
  await p.waitFor(`!!(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector(".vp-pick[aria-pressed='true']")`, "Alfie picked");
  assert.deepEqual((await p.eval(`fetch("/os/api/speech").then((r) => r.json())`)).pick, { voice: "ph_alfie", speed: 1 });
  assert.match(await p.eval<string>(`document.querySelector(".vp-current").textContent`), /Alfie/);
  await p.click(`(${rowOf("Alfie", "Phonon 31M (Gradium)")}).querySelector("[aria-label=\\"Alfie's stats\\"]")`, "Alfie's stats");
  await p.waitFor(`/Never sleeps/.test(document.querySelector(".vp-stats")?.textContent ?? "") && /runs on the processor/.test(document.querySelector(".vp-stats").textContent)`, "Alfie's stats: never sleeps, no graphics memory");
  await p.eval(`document.querySelector(".vp").scrollIntoView({ block: "start" })`);
  await p.settle();
  await shot(p, "6-settings-picked-phonon-stats.png");
  assert.equal(await p.eval(`[...document.querySelectorAll(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === "Speed").querySelector(".seg button").disabled`), true, "speed is Kokoro's only");
  assert.equal(await p.eval(`[...document.querySelectorAll(".toast")].some((t) => /couldn't|Couldn't/.test(t.textContent))`), false);
  assert.equal(JSON.parse(await p.eval<string>(`localStorage.getItem("bwos.prefs.v1")`)).voiceMode, "button", "on or off is this browser's");

  // a phone: the same list fits
  const phone = await open(box, "view=settings&section=voice", { voiceMode: "button" }, { width: 390, height: 844 });
  await phone.waitFor(`document.querySelectorAll(".vp-row").length > 0`, "the voice list on a phone");
  assert.equal(await phone.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, "no sideways scroll");
  await phone.eval(`document.querySelector(".vp").scrollIntoView({ block: "start" })`);
  await phone.settle();
  await shot(phone, "4-settings-voice-list-phone.png");
});

test("an OS with no voice service says so, and voice mode stays off, even where this browser had it on", { skip: SKIP }, async () => {
  const p = await open(bare, "view=settings&section=voice", { voiceMode: "button" });
  await p.waitFor(`/No voice service is set up on this OS/.test(${voiceRow}?.textContent ?? "")`, "the no-service note");
  assert.equal(await p.eval(`${voiceRow}.querySelector(".seg button.on")?.textContent`), "Off");
  assert.equal(await p.eval(`!!document.querySelector(".vp")`), false);
  assert.equal((await p.eval(`fetch("/os/api/config").then((r) => r.json())`)).speech, false, "the UI is told there's no service");
});

test("offline picker plays real samples before any downloads and leaves the selection alone", { skip: SKIP }, async () => {
  const p = await open(bare, "view=settings&section=voice");
  await p.eval(`(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() {
      this.onplaying = () => { window.sampleDuration = this.duration; };
      return play.call(this);
    };
  })()`);
  const button = (label: string) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  await p.waitFor(button("Browse voices"), "device picker");
  await p.waitFor(`document.querySelector('[aria-label="Voice source"]')?.textContent.includes("No voice connected")`, "source before installing a voice");
  assert.equal(await p.eval(`[...document.querySelectorAll("summary")].some(s => s.textContent.includes("Name pronunciations"))`), true);
  assert.equal(await p.eval(`Boolean(${button("Preview name")})`), false);
  const labelled = (label: string) => `document.querySelector('button[aria-label="${label}"]')`;
  await p.click(button("Browse voices"));
  await p.waitFor(labelled("Install Heart"), "install available before choosing");
  await shot(p, "5-offline-picker.png");
  await p.click(labelled("Play Heart sample"));
  await p.waitFor(labelled("Stop Heart sample"), "bundled sample");
  await p.waitFor(`[...performance.getEntriesByType('resource')].some((r) => r.name.endsWith('/voices/af_heart.mp3'))`, "pre-recorded file");
  await p.waitFor("window.sampleDuration > 3", "an actual sample played");
  await p.click(labelled("Stop Heart sample"));
  await p.click(button("Close voices"));
  assert.equal(await p.eval(`JSON.parse(localStorage.getItem("bwos.prefs.v1") || "{}").deviceVoice ?? null`), null);
});

// Opt-in acceptance with a cached pack on the OS that has no speech service.
test("on-device speech renders a real clip and plays it with no speech service", { skip: SKIP || (!process.env.BWOS_DEVICE_MODELS && "set BWOS_DEVICE_MODELS to the cached pack") }, async () => {
  const { pack } = await import("../src/lib/device/pack.ts");
  const { copyFileSync } = await import("node:fs");
  const p = await open(bare, "view=settings&section=voice");
  const button = (label: string) => `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
  const labelled = (label: string) => `document.querySelector('button[aria-label="${label}"]')`;
  await p.waitFor(button("Browse voices"), "device picker");
  await p.waitFor(`document.querySelector('[aria-label="Voice source"]')?.textContent.includes("No voice connected")`, "source before installing a voice");
  assert.equal(await p.eval(`[...document.querySelectorAll("summary")].some(s => s.textContent.includes("Name pronunciations"))`), true);
  assert.equal(await p.eval(`Boolean(${button("Preview name")})`), false);
  const files = pack("bf_lily");

  for (const f of files) copyFileSync(join(process.env.BWOS_DEVICE_MODELS!, f.name), join(dist, "assets", f.hash + ".bin"));
  await p.eval(`(async () => {
    const req = indexedDB.open("bwos-device-models", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    const db = await new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = reject; });
    for (const hash of ${JSON.stringify(files.map((f) => f.hash))}) {
      const bytes = await (await fetch("/assets/" + hash + ".bin")).arrayBuffer();
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put(bytes, hash);
      await new Promise((resolve,reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
    }
    db.close();
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function() {
      this.onplaying = () => { window.deviceDuration = this.duration; };
      return play.call(this);
    };
  })()`);
  const before = calls.length;
  await p.click(button("Browse voices"));
  await p.waitFor(labelled("Use Lily"), "detected previously downloaded UK voice");
  await p.click(button("Saved"));
  await p.waitFor(`!${labelled("Install Heart")} && ${labelled("Use Lily")}`, "only downloaded voices");
  await p.click(labelled("Use Lily"));

  await p.waitFor(button("Change voice"), "offline pack ready", 45000);
  await p.waitFor(`document.querySelector('[aria-label="Voice source"]')?.textContent.includes("Offline · This device · Lily")`, "source switches to installed voice");
  assert.equal(await p.eval(`${voiceRow}.querySelector(".seg button.on")?.textContent`), "Off");
  await p.click(`[...${voiceRow}.querySelectorAll(".seg button")].find((b) => b.textContent === "Button")`);
  // No first-use runtime or worker fetch is allowed after installation.
  assert.equal(await p.eval(`performance.getEntriesByType("resource").some(r => r.name.endsWith(".wasm") && r.decodedBodySize > 1000000)`), true);
  await p.offline(true);
  await p.click(button("Preview"));
  await p.waitFor("window.deviceDuration > 1", "playing a real greeting", 45000);
  await p.click(button("Stop"));
  await p.waitFor(button("Preview"), "stopped");
  await p.click(`[...document.querySelectorAll("summary")].find((s) => s.textContent.includes("Name pronunciations"))`);
  await p.eval(`for (const [placeholder, value] of [["Mira", "Mira"], ["Mee-rah", "Mee-rah"]]) {
    const el = document.querySelector('input[placeholder="' + placeholder + '"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } window.deviceDuration = 0;`);
  await p.waitFor(`!${button("Preview name")}.disabled`, "name can be previewed");
  await p.click(button("Preview name"));
  await p.waitFor("window.deviceDuration > 0.4", "spoken name in Lily", 45000);
  await p.click(`document.querySelector('input[placeholder="Mira"]').closest("details").querySelector(".btn.primary")`);
  await p.waitFor(button("Mira → Mee-rah · Edit"), "pronunciation saved");
  await shot(p, "6-offline-names.png");
  await p.offline(false);
  assert.equal(calls.length, before);
});

test("a second tab switching to local speech retires the first tab's online reader", { skip: SKIP }, async () => {
  const p = await open(box, "view=settings&section=voice", { voiceMode: "auto" });
  await p.waitFor(`document.querySelector(".vp-row")`, "online voices before the change");
  const other = await chrome!.newPage();
  try {
    await other.goto(box.base + "/?view=settings&section=voice");
    await other.waitFor(`document.querySelector(".vp-row")`, "same profile in another tab");
    await other.eval(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({
      ...JSON.parse(localStorage.getItem("bwos.prefs.v1")), deviceVoice: "bf_lily"
    }))`);
    await p.waitFor(`document.querySelector('[role="status"][aria-label="Voice source"]')?.textContent.includes("Offline · This device · Lily") && !document.querySelector(".vp-row")`, "first tab stops using the online voice", 3500);
    await p.click(`[...${voiceRow}.querySelectorAll(".seg button")].find((b) => b.textContent === "Button")`);
    await other.waitFor(`JSON.parse(localStorage.getItem("bwos.prefs.v1")).voiceMode === "button"`, "mode saved");
    assert.equal(await other.eval(`JSON.parse(localStorage.getItem("bwos.prefs.v1")).deviceVoice`), "bf_lily");
    await other.waitFor(`${voiceRow}.querySelector(".seg button.on")?.textContent === "Button"`, "automatic mode also turns off in the other tab", 3500);
  } finally { await other.close(); }
});

test("Studio never offers the previous image while the replacement Library photo is loading", { skip: SKIP }, async () => {
  const p = await open(bare, "view=studio");
  await p.waitFor(`document.querySelector(".studio-mode")`, "Studio");
  await p.click(`[...document.querySelectorAll(".studio-mode button")].find(b=>b.textContent.includes("Image Tools"))`);
  await p.waitFor(`document.querySelector(".tools")`, "image tools");
  await p.click(`[...document.querySelectorAll(".tools-tabs button")].find(b=>b.textContent.includes("Remove Background"))`);
  await p.eval(`(async () => {
    const canvas = document.createElement("canvas");
    const photo = await new Promise((resolve) => canvas.toBlob(resolve));
    const drop = new DataTransfer();
    drop.items.add(new File([photo], "A.png", { type:"image/png" }));
    document.querySelector(".tools").dispatchEvent(new DragEvent("drop", { bubbles:true, dataTransfer:drop }));
    const original = window.fetch;
    window.fetch = (url, ...args) => String(url).includes("B.png")
      ? new Promise(resolve => { window.finishB = () => resolve(new Response(photo)); })
      : original(url, ...args);
  })()`);
  const run = 'document.querySelector(".tools-body .btn.primary")';
  await p.waitFor(`document.querySelector(".tools").innerText.includes("A.png") && !${run}.disabled`, "photo A ready");
  await p.eval(`(() => {
    const drop = new DataTransfer();
    drop.setData("text/asset", "Library/B.png");
    document.querySelector(".tools").dispatchEvent(new DragEvent("drop", { bubbles:true, dataTransfer:drop }));
  })()`);
  await p.waitFor("!!window.finishB", "waiting for photo B");
  await p.settle();
  assert.equal(await p.eval(`${run}.disabled`), true, "cannot run A against the pending B selection");
  assert.equal(await p.eval(`!!document.querySelector(".tools-out-acts")`), false);
  await p.eval("window.finishB()");
  await p.waitFor(`document.querySelector(".tools").innerText.includes("B.png") && !${run}.disabled`, "B is ready");
  assert.equal(await p.eval(`!!document.querySelector(".tools-out-acts")`), false);
});

test("Settings: names to spell right are added, taken off and kept, here and on a phone's narrow screen", { skip: SKIP }, async () => {
  let p = await open(box, "view=settings&section=voice");
  const chips = () => p.eval<string[]>(`[...document.querySelectorAll(".spelled-list li > span")].map((e) => e.textContent)`);
  const add = `document.querySelector(".spelled-add button")`;
  await p.waitFor(`document.querySelector(".spelled .set-hint")?.textContent === "No names yet."`, "the empty list");
  assert.equal(await p.eval(`${add}.disabled`), true, "nothing typed, nothing to add");
  await p.fill(`document.querySelector(".spelled-add input")`, "Marisol, Harborline, Fernhill Landscaping and Garden Center", "the box");
  await p.click(add, "Add");
  await p.waitFor(`document.querySelectorAll(".spelled-list li").length === 3`, "the three names");
  assert.equal(await p.eval(`document.querySelector(".spelled-add input").value`), "");
  await p.eval(`document.querySelector(".spelled").scrollIntoView({ block: "center" })`);
  await p.settle();
  await shot(p, "6-names-to-spell-right.png");
  await p.click(`document.querySelector('[aria-label="Take Harborline off"]')`, "the X");
  await p.waitFor(`document.querySelectorAll(".spelled-list li").length === 2`, "one gone");
  p = await open(box, "view=settings&section=voice", undefined, { width: 390, height: 844 });
  await p.waitFor(`document.querySelectorAll(".spelled-list li").length === 2`, "kept on the server");
  assert.deepEqual(await chips(), ["Marisol", "Fernhill Landscaping and Garden Center"]);
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= innerWidth`), true, "no sideways scroll");
  assert.ok(await p.eval<number>(`document.querySelector(".spelled-list button").getBoundingClientRect().height`) >= 44, "easy to press with a thumb");
  await p.eval(`document.querySelector(".spelled").scrollIntoView({ block: "center" })`);
  await p.settle();
  await shot(p, "7-names-to-spell-right-phone.png");
});
