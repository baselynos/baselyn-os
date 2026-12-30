// Documents in a real browser: the built UI, served by a real OS server on a throwaway config and data folder, signed
// in as the owner, with a stand-in Whisper that records every piece it's sent. Headless Chrome is driven over the
// DevTools protocol (test/cdp.ts); its microphone is a steady tone the page is handed in place of a real one.
// What it guards (the fourth review of dictation and the helper panel): the helper's mic never records out of sight.
// Started in the question box, it stops the moment the panel is hidden, on the Comments tab or folded, as Stop does:
// the last piece still goes to Whisper and its words land in the question, which is still there when the panel is
// opened again. While it's on, the toolbar says so. `npm test` runs it when Chrome is found and skips it when not.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { newModel } from "../src/office/doc/model.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
const SAID = "Hello from the mic.";

let whisper: Server, heard = 0, box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page | null = null;

before(async () => {
  if (SKIP) return;
  whisper = createServer(async (req, res) => {
    // (each piece is asked about a second time, with a hint of how to write it: server/spoken.ts)
    if (!Buffer.concat(await Array.fromAsync(req)).includes('name="prompt"')) heard++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ success: true, text: SAID, language: "en", duration: 1 }));
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", r));
  // the real UI, built from this checkout into a folder of its own
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  const m = newModel();
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A short document." }] }] };
  mkdirSync(join(box.library, "Documents"), { recursive: true });
  writeFileSync(join(box.library, "Documents", "mic-check.docx"), await exportDocx(m));
  srv = await start(box, { BWOS_DIST: dist, BWOS_WHISPER_URL: `http://127.0.0.1:${(whisper.address() as { port: number }).port}` });
  chrome = await launch((found as { bin: string }).bin, ["--autoplay-policy=no-user-gesture-required"]);
});
after(async () => {
  // every step runs even if one before it fails; whatever failed is reported once they all have
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  await step(async () => {
    if (!srv || srv.exitCode !== null || srv.signalCode !== null) return;
    if (!(await Promise.race([stop(srv).then(() => true), limit(10_000)]))) { srv.kill("SIGKILL"); await Promise.race([new Promise((r) => srv.once("exit", r)), limit(5000)]); }
  });
  await step(() => whisper?.listening && new Promise<void>((r) => { whisper.closeAllConnections(); whisper.close(() => r()); }));
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});
const limit = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms).unref());

// ── In the page ──
const on = () => page!;
const q = JSON.stringify;
const question = `document.querySelector('textarea[aria-label="Ask the helper"]')`;
const helperMic = `document.querySelector(".doc-helper .dict button")`;
const helperLive = `!!document.querySelector(".doc-helper .dict.live")`;
const toolbarNote = `document.querySelector(".dict-elsewhere")?.textContent ?? null`;
const sideTab = (label: string) => `[...document.querySelectorAll(".doc-side .of-panel-head [role=tab]")].find((b) => b.textContent.includes(${q(label)}))`;
const micOff = `window.__tracks.length > 0 && window.__tracks.every((t) => t.readyState === "ended")`;
const BUSY = 20_000; // (a machine busy with the whole suite can be slow to hand a piece over)

/** A tab signed in as the owner, its microphone a steady tone, with the document open and the helper showing. */
async function openDocument() {
  await page?.close();
  page = await chrome!.newPage({ width: 1400, height: 900 });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`(() => {
    window.__tracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const ac = new AudioContext(); await ac.resume();
      const tone = ac.createOscillator(), gain = ac.createGain(), out = ac.createMediaStreamDestination();
      tone.frequency.value = 440; gain.gain.value = 0.3; tone.connect(gain).connect(out); tone.start();
      window.__tracks.push(...out.stream.getTracks());
      return out.stream;
    };
  })();`);
  await page.goto(`${box.base}/?view=office`);
  await on().eval(`fetch("/os/api/office/open?loc=" + encodeURIComponent("l/Documents/mic-check.docx")).then((r) => r.status)`);
  await page.goto(`${box.base}/?view=office`);
  await on().waitFor(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("mic-check.docx"))`, "the document in Recent", BUSY);
  await on().click(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("mic-check.docx"))`, "the document");
  await on().waitFor(`${question} && ${helperMic}`, "the helper's question box and its mic", 20_000);
}
/** The helper's mic on, recording, and the toolbar saying so. */
async function startHelperMic() {
  await on().click(helperMic, "the helper's mic");
  await on().waitFor(helperLive, "the helper's mic recording", BUSY);
  await on().waitValue(toolbarNote, "The helper's mic is onStop", "the toolbar's note that a mic is on", BUSY);
  // something said: the meter has heard the tone (a piece with no sound in it is never sent, by design), then a little more
  await on().waitFor(`parseFloat(document.querySelector(".doc-helper .dict-meter i")?.style.width ?? "0") > 0`, "the meter to hear the tone", BUSY);
  await new Promise((r) => setTimeout(r, 600));
}

test("hiding the helper panel stops its mic as Stop does: on the Comments tab or folded, nothing records out of sight, and what was said is kept", { skip: SKIP, timeout: 120_000 }, async () => {
  await openDocument();
  // the Comments tab
  await startHelperMic();
  const before = heard;
  await on().click(sideTab("Comments"), "the Comments tab");
  await on().waitFor(`!(${helperLive})`, "the helper's mic to stop when the panel is hidden", BUSY);
  await on().waitFor(micOff, "the microphone itself to be let go", BUSY);
  await on().waitValue(toolbarNote, null, "no mic left on", BUSY);
  await on().waitFor(`${question}.value === ${q(SAID)}`, "the last piece written into the question, hidden or not", BUSY);
  assert.equal(heard, before + 1, "the last piece went to Whisper once");
  await on().click(sideTab("Helper"), "the Helper tab");
  assert.equal(await on().eval(`${question}.value`), SAID, "the question is there when the panel shows again");
  // folded
  await startHelperMic();
  await on().click(`document.querySelector('button[title="Fold the panel"]')`, "Fold the panel");
  await on().waitFor(`!(${helperLive})`, "the helper's mic to stop when the panel folds", BUSY);
  await on().waitFor(micOff, "the microphone to be let go", BUSY);
  await on().waitValue(toolbarNote, null, "no mic left on", BUSY);
  await on().waitFor(`${question}.value === ${q(`${SAID} ${SAID}`)}`, "the second piece added to the question", BUSY);
  await on().click(`document.querySelector('button[title="Open the helper"]')`, "Open the helper");
  assert.equal(await on().eval(`${question}.value`), `${SAID} ${SAID}`);
  assert.equal(heard, before + 2);
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});

test("the toolbar's Stop stops the helper's mic too", { skip: SKIP, timeout: 60_000 }, async () => {
  await openDocument();
  await startHelperMic();
  await on().click(`[...document.querySelectorAll(".dict-elsewhere button")].find((b) => b.textContent === "Stop")`, "the toolbar's Stop");
  await on().waitFor(`!(${helperLive})`, "the helper's mic to stop", BUSY);
  await on().waitFor(micOff, "the microphone to be let go", BUSY);
  await on().waitFor(`${question}.value.includes(${q(SAID)})`, "the words written into the question", BUSY);
  assert.deepEqual(page!.errors.splice(0), [], "no errors in the page");
});
