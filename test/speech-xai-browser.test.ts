// Settings → Voice in a real browser with xAI's voices (server/speech-xai.ts): the built UI on a real OS server with the
// home voice stand-in (the real service's list, test/fixtures/voice-tts-voices.json) and the xAI sign-in helper's
// stand-in (test/fixtures/fake-xai-voice.mjs). xAI's voices are a group of their own under the home ones, with one plain
// line above it; a sample plays through the helper; picking one keeps it. An OS without the sign-in shows neither.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_VOICE_SHOTS=<folder> saves
// screenshots of what it checks.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { SILENT } from "../src/lib/speech.ts";
import { XAI_NOTE } from "../src/lib/speech-text.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const VOICES = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "voice-tts-voices.json"), "utf8"));
const CLIP = Buffer.concat(Array(15).fill(Buffer.from(SILENT.split(",")[1], "base64"))); // a real MP3, ~2.5 s of silence
const SHOTS = process.env.BWOS_VOICE_SHOTS ?? "";
let tts: Server, box: Box, bare: Box, srv: ChildProcess, bareSrv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page | null = null, LOG = "";

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  tts = createServer(async (req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, device: "cuda", loaded: true }));
    if (req.url === "/voices") return void res.end(JSON.stringify(VOICES));
    res.writeHead(200, { "content-type": "audio/mpeg", "x-voice": "af_heart" });
    res.end(CLIP);
  });
  await new Promise<void>((r) => tts.listen(0, "127.0.0.1", () => r()));
  [box, bare] = await Promise.all([sandbox(), sandbox()]);
  const PY = join(box.dir, "hermes-python"), HERMES = join(box.dir, "hermes-agent"), AUDIO = join(box.dir, "clip.mp3");
  writeFileSync(PY, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "fixtures", "fake-xai-voice.mjs")}" "$@"\n`, { mode: 0o755 });
  mkdirSync(HERMES);
  writeFileSync(AUDIO, CLIP);
  LOG = join(box.dir, "xai.log");
  configure(box, (c) => { c.studio.video = { xai: { python: PY, hermes: HERMES } }; });
  const url = `http://127.0.0.1:${(tts.address() as any).port}`;
  [srv, bareSrv] = await Promise.all([
    start(box, { BWOS_DIST: dist, BWOS_SPEECH_URL: url, FAKE_XAI_LOG: LOG, FAKE_XAI_AUDIO: AUDIO }),
    start(bare, { BWOS_DIST: dist, BWOS_SPEECH_URL: url }),
  ]);
  chrome = await launch((found as { bin: string }).bin, ["--autoplay-policy=no-user-gesture-required", "--mute-audio"]);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await page?.close().catch(() => {});
  await chrome?.close().catch(() => {});
  for (const s of [srv, bareSrv]) if (s && s.exitCode === null && s.signalCode === null) await stop(s);
  if (tts?.listening) tts.close();
  for (const dir of [dist, box?.dir, bare?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

async function open(on: Box, size = { width: 1280, height: 860 }) {
  await page?.close();
  page = await chrome!.newPage(size);
  await page.init(`try { if (!sessionStorage.getItem("t")) { localStorage.clear(); localStorage.setItem("bwos.prefs.v1", ${JSON.stringify(JSON.stringify({ voiceMode: "button" }))}); sessionStorage.setItem("t", "1"); } } catch {}`);
  await page.cookie({ name: "bwos", value: TOKEN, url: on.base });
  await page.goto(`${on.base}/?view=settings&section=voice`);
  await page.waitFor(`document.querySelectorAll(".vp-row").length > 0`, "the voice list");
  await page.settle();
  return page;
}
const shot = async (p: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, name), await p.shot()); };
const XG = `[...document.querySelectorAll(".vp-group")].find((g) => g.querySelector(".vp-engine").textContent === "xAI (Grok)")`;
const row = (name: string) => `[...(${XG}).querySelectorAll(".vp-row")].find((r) => r.querySelector(".vp-name").textContent === ${JSON.stringify(name)})`;
const runs = () => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("xAI's voices: their own group under the home ones, one plain line above it, a sample that plays, a pick that's kept", { skip: SKIP }, async () => {
  const p = await open(box);
  await p.waitFor(`!!(${XG})`, "the xAI group");
  const engines = await p.eval<string[]>(`[...document.querySelectorAll(".vp-engine")].map((e) => e.textContent)`);
  assert.equal(engines.at(-1), "xAI (Grok)", "last, under the home voices");
  assert.equal(engines.length, 6, "the five home engines as before, then xAI");
  assert.equal(await p.eval(`(${XG}).previousElementSibling?.textContent`), XAI_NOTE, "the line right above the group");
  assert.equal(await p.eval(`(${XG}).previousElementSibling?.className`), "set-hint", "in the hint style Settings already uses");
  assert.equal(await p.eval(`(${XG}).querySelector(".vp-line").textContent`), "on your Grok sign-in");
  await p.eval(`(${XG}).open = true`);
  await p.settle();
  assert.deepEqual(await p.eval(`[...(${XG}).querySelectorAll(".vp-name")].map((e) => e.textContent)`), ["Eve", "Rex"]);
  assert.equal(await p.eval(`(${row("Eve")}).querySelector(".vp-sum").textContent`), "ready");
  assert.equal(await p.eval(`(${row("Eve")}).querySelectorAll("button").length`), 3, "pick, play, stats: the same row as a home voice");
  const words = await p.eval<string>(`(${XG}).parentElement.textContent`);
  assert.doesNotMatch(words, /xai_|oauth|api key|\b[45]\d\d\b/i, "no ids, codes or sign-in jargon on screen");
  await p.eval(`(${XG}).scrollIntoView({ block: "center" })`);
  await p.settle();
  await shot(p, "x1-settings-xai-group.png");

  // stats in plain words
  await p.click(`(${row("Eve")}).querySelector("[aria-label=\\"Eve's stats\\"]")`, "Eve's stats");
  await p.waitFor(`/Where it runs/.test(document.querySelector(".vp-stats")?.textContent ?? "")`, "Eve's stats");
  assert.match(await p.eval<string>(`document.querySelector(".vp-stats").textContent`), /words of each reply go to xAI/);
  await shot(p, "x2-settings-xai-stats.png");
  await p.click(`(${row("Eve")}).querySelector("[aria-label=\\"Eve's stats\\"]")`, "close Eve's stats");

  // the sample: spoken once through the helper, then played from the OS's copy
  await p.click(`(${row("Eve")}).querySelector("[aria-label=\\"Play Eve's sample\\"]")`, "Play Eve");
  await p.waitFor(`!!(${row("Eve")}).querySelector("[aria-label=\\"Stop Eve's sample\\"]")`, "Stop while it plays", 10_000);
  await p.waitFor(`!!(${row("Eve")}).querySelector("[aria-label=\\"Play Eve's sample\\"]")`, "the sample finished", 15_000);
  assert.equal(await p.eval(`[...document.querySelectorAll(".toast")].some((t) => /Couldn't/.test(t.textContent))`), false, "it played");
  const spoke = runs().filter((r) => r.cmd === "speak");
  assert.equal(spoke.length, 1);
  assert.match(spoke[0].input.text, /^Hi, I'm Eve/);

  // pick Eve: kept on the server, the Voice row says so, and speed works
  await p.click(`(${row("Eve")}).querySelector(".vp-pick")`, "pick Eve");
  await p.waitFor(`!!(${row("Eve")}).querySelector(".vp-pick[aria-pressed='true']")`, "Eve picked");
  await p.waitFor(`[...document.querySelectorAll(".toast")].some((t) => /Eve picked\. Replies go to xAI to be read/.test(t.textContent))`, "the toast");
  assert.deepEqual((await p.eval(`fetch("/os/api/speech").then((r) => r.json())`)).pick, { voice: "xai_eve", speed: 1 });
  assert.match(await p.eval<string>(`document.querySelector('[aria-label="Voice source"]').textContent`), /External · xAI · Eve/);
  assert.match(await p.eval<string>(`document.querySelector(".vp-current").textContent`), /Eve · xAI \(Grok\)/);
  assert.equal(await p.eval(`[...document.querySelectorAll(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === "Speed").querySelector(".seg button").disabled`), false, "xAI takes a speed");
  await p.eval(`document.querySelector(".vp").scrollIntoView({ block: "start" })`);
  await p.settle();
  await shot(p, "x3-settings-xai-picked.png");

  // a phone: it fits
  const phone = await open(box, { width: 390, height: 844 });
  await phone.waitFor(`!!(${XG})`, "the xAI group on a phone");
  assert.equal(await phone.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`), true, "no sideways scroll");
  await phone.eval(`(${XG}).scrollIntoView({ block: "center" })`);
  await phone.settle();
  await shot(phone, "x4-settings-xai-phone.png");
});

test("an OS without the xAI sign-in: no xAI group and no line about it", { skip: SKIP }, async () => {
  const p = await open(bare);
  const engines = await p.eval<string[]>(`[...document.querySelectorAll(".vp-engine")].map((e) => e.textContent)`);
  assert.equal(engines.length, 5);
  assert.ok(!engines.includes("xAI (Grok)"));
  assert.equal(await p.eval(`document.querySelector(".vp").textContent.includes(${JSON.stringify(XAI_NOTE)})`), false);
});
