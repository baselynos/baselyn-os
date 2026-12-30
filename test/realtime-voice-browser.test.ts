// Real call UI and relay, a silent synthetic microphone and a loopback provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { findChrome, launch } from "./cdp.ts";
import { client, configure, freePort, sandbox, start, stop, TOKEN } from "./helpers.ts";

const found = findChrome();
if (!("bin" in found) && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(found.why);

test("Live Voice keeps Hang up on warnings and stops the microphone and timer on remote close", {
  skip: "bin" in found ? false : found.why,
}, async (t) => {
  if (!("bin" in found)) return;
  const dist = mkdtempSync(join(tmpdir(), "bwos-call-ui-"));
  const box = await sandbox();
  t.after(() => {
    for (const dir of [dist, box.dir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  configure(box, c => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [
      { id: "default", name: "Fern", role: "Editor" }, { id: "reed", name: "Reed", role: "Planner" },
    ] };
  });
  const { build } = await import("vite");
  await build({ logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  const port = await freePort();
  const fake = new WebSocketServer({ host: "127.0.0.1", port });
  await once(fake, "listening");
  const url = `ws://127.0.0.1:${port}`;
  const server = await start(box, { BWOS_DIST: dist, BWOS_OPENAI_REALTIME_URL: url, BWOS_XAI_REALTIME_URL: url });
  const chrome = await launch(found.bin, ["--autoplay-policy=no-user-gesture-required"]);
  try {
    const api = client(box);
    assert.equal((await api.patch("/os/api/voice/realtime/config", {
      enabled: true, provider: "openai", openaiApiKey: crypto.randomUUID(),
    })).status, 200);
    const page = await chrome.newPage();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async () => {
        window.synthetic = new AudioContext();
        const stream = synthetic.createMediaStreamDestination().stream;
        window.track = stream.getAudioTracks()[0];
        return stream;
      }});
    `);
    await page.goto(box.base + "/?crew=chat&profile=reed");
    const button = 'document.querySelector(".rtv-call-btn")';
    const label = 'document.querySelector(".rtv-status-label")?.textContent';
    await page.waitFor(button, "call button");
    // Listen before the click, including when the relay beats the browser's
    // click acknowledgement back to the runner.
    async function nextSetup() {
      const signal = AbortSignal.timeout(15_000);
      const [provider] = await once(fake, "connection", { signal });
      provider.send(JSON.stringify({ type: "session.created" }));
      const [message] = await once(provider, "message", { signal });
      return { provider, message };
    }
    const opening = nextSetup();
    await page.click(button);
    const { provider, message } = await opening;
    const setup = JSON.parse(message.toString());
    assert.equal(setup.type, "session.update");
    assert.match(setup.session.instructions, /Reed.*Planner/);
    assert.equal(setup.session.audio.output.voice, "alloy");
    await page.waitValue(label, "Connecting…", "waiting for provider");
    provider.send(JSON.stringify({ type: "session.updated" }));
    await page.waitValue(label, "Listening", "accepted call");
    assert.ok(await page.eval('document.querySelector(".rtv-drawer-sub").textContent.includes("Hands Free")'));
    assert.ok(!(await page.eval('document.querySelector(".rtv-controls").textContent.includes("Hands Free")')));
    provider.send(JSON.stringify({ type: "error", error: { message: "example" } }));
    await page.waitFor('document.querySelector(".rtv-alert")', "warning");
    assert.equal(await page.eval('document.querySelector(".rtv-hangup").textContent.trim()'), "Hang up");
    assert.equal(await page.eval("track.readyState"), "live");
    provider.close(1000);
    await page.waitValue(label, "Call ended", "ended status");
    assert.equal(await page.eval("track.readyState"), "ended");
    const timer = 'document.querySelector(".rtv-ticker").textContent';
    const end = await page.eval(timer);
    await page.eval("new Promise(resolve => setTimeout(resolve, 1200))");
    assert.equal(await page.eval(timer), end);
    const retry = nextSetup();
    await page.click('[...document.querySelectorAll(".rtv-controls button")].find(b => b.textContent.trim() === "Try again")');
    const next = await retry;
    const closed = once(next.provider, "close", { signal: AbortSignal.timeout(8_000) });
    // (refused, then the plain setup too)
    for (let i = 0; i < 2; i++) next.provider.send(JSON.stringify({ type: "error", error: { message: "example" } }));
    await closed;
    await page.waitValue(label, "Call ended", "setup failure");
    assert.equal(await page.eval("track.readyState"), "ended");
    assert.ok(!(await page.eval('document.querySelector(".rtv-alert").textContent')).includes("example"));
    assert.match(await page.eval('document.querySelector(".rtv-alert").textContent'), /refused the setup/);
    const reads = 'performance.getEntriesByType("resource").filter(r => r.name.endsWith("/voice/realtime/config")).length';
    await page.settle();
    const count = await page.eval(reads);
    await page.click('document.querySelector(".rtv-hangup")');
    await page.settle();
    assert.equal(await page.eval(reads), count);
    await page.close();
  } finally {
    await chrome.close();
    for (const socket of fake.clients) socket.terminate();
    fake.close();
    await stop(server);
  }
});

test("the space bar holds the Talk button in a push-to-talk call, but not while typing", {
  skip: "bin" in found ? false : found.why,
}, async (t) => {
  if (!("bin" in found)) return;
  const dist = mkdtempSync(join(tmpdir(), "bwos-call-key-"));
  const box = await sandbox();
  t.after(() => {
    for (const dir of [dist, box.dir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  configure(box, c => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Fern", role: "Editor" }] };
  });
  const { build } = await import("vite");
  await build({ logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  const port = await freePort();
  const fake = new WebSocketServer({ host: "127.0.0.1", port });
  await once(fake, "listening");
  const url = `ws://127.0.0.1:${port}`;
  const server = await start(box, { BWOS_DIST: dist, BWOS_OPENAI_REALTIME_URL: url, BWOS_XAI_REALTIME_URL: url });
  const chrome = await launch(found.bin, ["--autoplay-policy=no-user-gesture-required"]);
  try {
    assert.equal((await client(box).patch("/os/api/voice/realtime/config", {
      enabled: true, provider: "openai", openaiApiKey: crypto.randomUUID(), pushToTalk: true,
    })).status, 200);
    const page = await chrome.newPage();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async () => {
        window.synthetic = new AudioContext();
        return synthetic.createMediaStreamDestination().stream;
      }});
    `);
    await page.goto(box.base + "/?crew=chat&profile=default");
    await page.waitFor('document.querySelector(".rtv-call-btn")', "call button");
    const signal = AbortSignal.timeout(15_000);
    const opening = once(fake, "connection", { signal });
    await page.click('document.querySelector(".rtv-call-btn")');
    const [provider] = await opening;
    const sent: string[] = [];
    provider.on("message", (raw: Buffer) => sent.push(JSON.parse(raw.toString()).type));
    provider.send(JSON.stringify({ type: "session.created" }));
    await once(provider, "message", { signal });
    provider.send(JSON.stringify({ type: "session.updated" }));
    const talk = 'document.querySelector(".rtv-talk").textContent.trim()';
    await page.waitValue(talk, "Hold to talk", "talk button");
    assert.equal(await page.eval('document.querySelector(".rtv-talk").getAttribute("aria-keyshortcuts")'), "Space");
    // The button says it's let go before the turn has gone through the OS to the provider: wait for it to get there, then
    // look again a moment later, so one sent twice is caught too.
    const count = (what: string) => sent.filter(type => type === what).length;
    const turns = async (n: number) => {
      for (const until = Date.now() + 10_000; count("input_audio_buffer.commit") < n && Date.now() < until;) await delay(20);
      await page.settle();
      await delay(100);
      assert.equal(count("input_audio_buffer.commit"), n);
    };
    const key = (type: string, from: string, repeat = false) => page.eval(
      `${from}.dispatchEvent(new KeyboardEvent("${type}", { code: "Space", key: " ", bubbles: true, cancelable: true, repeat: ${repeat} }))`);

    // Typing a space in a field is still a space.
    await page.eval('document.body.appendChild(Object.assign(document.createElement("input"), { id: "typing" }))');
    assert.equal(await key("keydown", 'document.getElementById("typing")'), true);
    await key("keyup", 'document.getElementById("typing")');
    await page.settle();
    assert.equal(await page.eval(talk), "Hold to talk");
    assert.ok(!sent.includes("input_audio_buffer.commit"));

    // Anywhere else it holds the Talk button, once, and letting go sends the turn.
    assert.equal(await key("keydown", "document.body"), false);
    await page.waitValue(talk, "Release to send", "held");
    assert.equal(await key("keydown", "document.body", true), false);
    assert.equal(await page.eval(talk), "Release to send");
    await key("keyup", "document.body");
    await page.waitValue(talk, "Hold to talk", "released");
    await turns(1);
    assert.equal(count("response.create"), 1);

    // A quick tap ends cleanly, and leaving the window lets go.
    await page.eval(`(() => { for (const type of ["keydown", "keyup"]) document.body.dispatchEvent(
      new KeyboardEvent(type, { code: "Space", key: " ", bubbles: true, cancelable: true })); })()`);
    await page.waitValue(talk, "Hold to talk", "tap");
    await key("keydown", "document.body");
    await page.waitValue(talk, "Release to send", "held again");
    await page.eval('window.dispatchEvent(new Event("blur"))');
    await page.waitValue(talk, "Hold to talk", "let go on blur");
    await turns(3);
    await page.close();
  } finally {
    await chrome.close();
    for (const socket of fake.clients) socket.terminate();
    fake.close();
    await stop(server);
  }
});
