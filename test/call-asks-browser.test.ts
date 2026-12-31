// A live call's harder questions in the real call window: a real OS, a stand-in voice provider and a stand-in agent.
// BWOS_SHOTS=<folder> keeps pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { findChrome, launch } from "./cdp.ts";
import { AGENT_KEY, client, configure, freePort, sandbox, start, stop, TOKEN } from "./helpers.ts";

const found = findChrome();
if (!("bin" in found) && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(found.why);
const SHOTS = process.env.BWOS_SHOTS && process.env.BWOS_SHOTS !== "off" ? process.env.BWOS_SHOTS : "";

test("a harder question gets a card, its answer opens over the call, and Approve is a tap on the card", {
  skip: "bin" in found ? false : found.why,
}, async (t) => {
  if (!("bin" in found)) return;
  const dist = mkdtempSync(join(tmpdir(), "bwos-call-asks-")), box = await sandbox();
  t.after(() => { for (const dir of [dist, box.dir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

  // The full agent: one chat, each message answered when the test says.
  const asked: { input: string; url: string; res: ServerResponse }[] = [];
  let chats = 0;
  const hermes = createServer((req, res) => {
    let raw = "";
    req.on("data", c => { raw += c; });
    req.on("end", () => {
      const url = req.url ?? "";
      if (url.endsWith("/chat/stream")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(": open\n\n");
        return asked.push({ input: JSON.parse(raw).input, url, res });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.method === "POST" && url.endsWith("/api/sessions") ? { session: { id: `call-chat-${++chats}` } } : {}));
    });
  });
  await new Promise<void>(resolve => hermes.listen(0, "127.0.0.1", resolve));
  const answer = (i: number, content: string) => {
    for (const [event, data] of [["assistant.completed", { content }], ["run.completed", {}]] as const) asked[i].res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    asked[i].res.end();
  };

  configure(box, c => {
    c.hermes = { ...c.hermes, api: `http://127.0.0.1:${(hermes.address() as { port: number }).port}`, profiles: [{ id: "default", name: "Fern", role: "Editor" }] };
  });
  const { build } = await import("vite");
  await build({ logLevel: "error", build: { outDir: dist, copyPublicDir: false } });
  const port = await freePort(), fake = new WebSocketServer({ host: "127.0.0.1", port });
  await once(fake, "listening");
  const server = await start(box, { BWOS_DIST: dist, BWOS_OPENAI_REALTIME_URL: `ws://127.0.0.1:${port}`, HERMES_KEY_DEFAULT: "made-up-" + "d".repeat(24), BWOS_AGENT_KEYS: `fern:${AGENT_KEY}` });
  const chrome = await launch(found.bin, ["--autoplay-policy=no-user-gesture-required"]);
  try {
    const api = client(box);
    assert.equal((await api.patch("/os/api/voice/realtime/config", { enabled: true, provider: "openai", openaiApiKey: crypto.randomUUID() })).status, 200);
    const page = await chrome.newPage();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.init(`Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {value: async () => {
      window.synthetic = new AudioContext();
      const out = synthetic.createMediaStreamDestination(), voice = synthetic.createBufferSource();
      // Someone talking: a pitch and what rings above it, never still.
      const sound = synthetic.createBuffer(1, synthetic.sampleRate * 2, synthetic.sampleRate), x = sound.getChannelData(0);
      for (let i = 0, turn = 0; i < x.length; i++) {
        const t = i / synthetic.sampleRate;
        turn += 2 * Math.PI * 128 * (1 + 0.12 * Math.sin(2 * Math.PI * 2.5 * t)) / synthetic.sampleRate;
        for (let k = 1; k <= 12; k++) x[i] += Math.sin(turn * k + k * k) / k * 0.15 * (0.75 + 0.25 * Math.sin(2 * Math.PI * 4 * t));
      }
      voice.buffer = sound; voice.loop = true; voice.connect(out); voice.start();
      return out.stream;
    }});`);
    await page.goto(box.base + "/?crew=chat&profile=default");
    await page.waitFor('document.querySelector(".rtv-call-btn")', "call button");
    const opening = once(fake, "connection", { signal: AbortSignal.timeout(15_000) });
    await page.click('document.querySelector(".rtv-call-btn")');
    const [voice] = await opening;
    const got: any[] = [];
    voice.on("message", (raw: Buffer) => {
      const event = JSON.parse(raw.toString());
      got.push(event);
      if (event.type === "session.update") say({ type: "session.updated" });
      if (event.type === "response.create" && next) { const say = next; next = null; say(); }
      else if (event.type === "response.create") { // told to speak, it does
        const id = `told${got.length}`;
        say({ type: "response.created", response: { id } });
        say({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(4_800).toString("base64") });
        say({ type: "response.done", response: { id, status: "completed" } });
      }
    });
    let next: (() => void) | null = null;
    const say = (event: object) => voice.send(JSON.stringify(event));
    say({ type: "session.created" });
    let n = 0;
    const turn = (you: string, words: string, question?: string) => {
      const id = `r${++n}`;
      say({ type: "input_audio_buffer.speech_started", item_id: `y${n}` });
      say({ type: "input_audio_buffer.speech_stopped", item_id: `y${n}` });
      const m = n;
      next = () => {
        say({ type: "response.created", response: { id } });
        say({ type: "response.output_audio.delta", response_id: id, delta: Buffer.alloc(4_800).toString("base64") });
        say({ type: "response.output_audio_transcript.done", response_id: id, item_id: `a${m}`, transcript: words });
        if (question) say({ type: "response.function_call_arguments.done", response_id: id, call_id: `c${m}`, name: "look_deeper", arguments: JSON.stringify({ question }) });
        say({ type: "response.done", response: { id, status: "completed" } });
      };
      say({ type: "conversation.item.input_audio_transcription.completed", item_id: `y${n}`, transcript: you });
    };
    const card = (state: string) => `document.querySelector(".rtv-ask.${state}")`;
    const button = (words: string) => `[...document.querySelectorAll(".rtv-ask button")].find(b => b.textContent.trim() === ${JSON.stringify(words)})`;
    const told = () => got.filter(e => e.item?.role === "user").map(e => e.item.content[0].text as string);
    const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error(`timed out: ${what}; heard ${JSON.stringify(got.map(e => e.type))}`); };
    const shot = async (name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.settle(); writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); } };
    await page.waitValue('document.querySelector(".rtv-status-label")?.textContent', "Listening", "accepted call");

    turn("Did Tomas send the plate photos, and is the menu page still on for Friday?", "Let me look. That can take a minute, so keep talking.", "Did Tomas send the plate photos, and is the menu page still on for Friday?");
    await page.waitFor(card("working"), "the card");
    assert.match(await page.eval(`${card("working")}.textContent`), /^Looking it up0:0\d/);
    assert.equal(await page.eval('document.querySelector(".rtv-tool-pill")'), null, "no pill beside its card");
    await page.waitValue('document.querySelector(".rtv-status-label")?.textContent', "Listening", "the call isn't stuck thinking"); // (it may still be saying its last word)
    await until(() => asked.length === 1, "the agent was asked");
    assert.match(asked[0].input, /^Did Tomas send[^\n]+\n\n\(I asked this on a live voice call/);
    turn("What else is waiting on me?", "Two asks. The window card proof, and a quote for the bakery.");
    await shot("1-working");

    answer(0, "Yes to both.\n\n- Tomas sent **three plate photos** last night.\n- The menu page is still on for Friday. The sign shop prints the window card Thursday.");
    await page.waitFor(card("done"), "found it");
    await until(() => told().length === 1, "told in the call");
    assert.match(told()[0], /three plate photos/);
    await shot("2-found");
    await page.click(button("Read it all"));
    await page.waitFor(`${card("done")}.querySelector("strong")`, "the whole answer");
    assert.equal(await page.eval('document.querySelector(".rtv-status-label").textContent !== "Call ended"'), true);
    await shot("3-read");
    await page.click(button("Close"));

    turn("Tell Tomas we're good for Friday.", "I'll write it up.", "Tell Tomas we're good for Friday.");
    await until(() => asked.length === 2, "asked again");
    assert.equal(asked[1].url, asked[0].url, "the same chat");
    const filed = await fetch(`${box.base}/os/api/agent/asks`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "go", title: "Text Tomas: “We’re good for Friday.”", detail: "To his cell.", task: /CALL-[A-Z2-9]{10}/.exec(asked[1].input)![0] }) });
    assert.equal(filed.status, 200, await filed.text());
    await page.waitFor(card("needs"), "needs a tap");
    assert.match(await page.eval(`${card("needs")}.textContent`), /Needs your tap.*To his cell\..*Nothing has happened yet\. Also in Approvals\./);
    assert.equal(await page.eval(card("working")), null, "the question that led to it is that same card");
    const bar = `[...document.querySelectorAll("button, [role=status], div")].some(e => /^Fern needs your go/.test(e.textContent.trim()))`;
    await page.waitFor(bar, "the bar on top");
    await shot("4-needs");
    answer(1, "It's written and waiting in Asks.");
    await page.click(button("Approve"));
    await until(() => asked.length === 3, "the approval reached the agent");
    assert.match(asked[2].input, /tapped Approve on your ask .*, on a live call\.\nThe ask: Text Tomas: “We’re good for Friday\.”\nTo his cell\.\n\nRun exactly that step now/);
    assert.equal(asked[2].url, asked[0].url);
    await page.waitFor(`!${card("needs")}`, "the card is settled");
    await page.waitFor(`!${bar}`, "and the bar on top goes with it");
    answer(2, "Sent.");
    await page.waitFor(`[...document.querySelectorAll(".rtv-ask-name")].some(e => e.textContent === "Done")`, "done");

    if (SHOTS) {
      turn("And who is free Friday?", "Let me look.", "Who is free on Friday?");
      await page.waitFor(card("working"), "one more");
      await page.eval('document.documentElement.setAttribute("data-theme", "light")');
      await shot("5-light");
    }
    const width = await page.eval('(() => { const d = document.querySelector(".rtv-drawer"); return d.scrollWidth <= d.clientWidth && [...d.querySelectorAll(".rtv-ask")].every(a => a.scrollWidth <= a.clientWidth); })()');
    assert.ok(width, "nothing runs out of the window");
    await page.close();
  } finally {
    await chrome.close();
    for (const socket of fake.clients) socket.terminate();
    fake.close();
    await stop(server);
    hermes.closeAllConnections();
    hermes.close();
  }
});
