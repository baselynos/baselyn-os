import assert from "node:assert/strict";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import type { Agent } from "undici";
import { configure, sandbox, useSandbox } from "./helpers.ts";

// The default run shortens only this test process's default fetch timers. The opt-in run uses Node's real timers.
const slow = process.env.BWOS_TEST_SLOW_TRANSCRIPTION === "1";

test("voice and Whisper wait through delayed response headers and body", { timeout: slow ? 335_000 : 10_000 }, async (t) => {
  const box = await sandbox();
  t.after(() => rmSync(box.dir, { recursive: true, force: true }));
  const headerDelay = slow ? 310_000 : 2_000, bodyDelay = slow ? 25 : 2_000;
  const speaker = { id: "you", label: "You", kind: "you", guess: null, sure: true };
  const voice = { speakers: [speaker], segments: [] };
  const plain = { text: "Sample transcript." };
  const server = createServer((req, res) => {
    req.resume().once("end", () => {
      const sendHeaders = () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.flushHeaders();
        const body = req.url === "/voice/transcribe" ? voice : plain;
        const sendBody = setTimeout(() => res.end(JSON.stringify(body)), bodyDelay);
        res.once("close", () => clearTimeout(sendBody));
      };
      // A separate control sends its headers right away to exercise the body timeout by itself.
      const send = setTimeout(sendHeaders, req.url === "/body-control" ? 0 : headerDelay);
      res.once("close", () => clearTimeout(send));
    });
  }).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  configure(box, (cfg) => { cfg.appLine = { transcript: url + "/voice" }; });
  useSandbox(box);
  process.env.BWOS_WHISPER_URL = url + "/whisper";
  const abs = join(box.dir, "sample.aac");
  writeFileSync(abs, "Synthetic audio for the stand-ins");

  // Load Node's bundled implementation before importing the dispatcher package, just as building the request does.
  const form = new FormData();
  const { Agent, getGlobalDispatcher } = await import("undici");
  const previousDispatcher = getGlobalDispatcher();
  if (!slow) {
    const short = new Agent({ headersTimeout: 60, bodyTimeout: 60 });
    const nativeFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit & { dispatcher?: Agent }) => {
      const options = { ...init, dispatcher: init?.dispatcher ?? short };
      return nativeFetch(input, options);
    });
    t.after(() => short.destroy());
    await assert.rejects(fetch(url + "/header-control", { method: "POST", body: form }),
      (error: TypeError) => (error.cause as { code?: string })?.code === "UND_ERR_HEADERS_TIMEOUT");
    const response = await fetch(url + "/body-control", { method: "POST", body: form });
    await assert.rejects(response.json(), (error: TypeError) => (error.cause as { code?: string })?.code === "UND_ERR_BODY_TIMEOUT");
  }

  const { enrollVoice, transcriptByVoice } = await import("../server/app-line/transcript.ts");
  const { whisper } = await import("../server/talk.ts");
  const started = performance.now();
  const results = await Promise.all([
    transcriptByVoice([{ abs, offset: 0, seconds: 1, kind: "in-person" }], "sample-owner", []),
    whisper(abs),
  ]);
  assert.deepEqual(results, [voice, plain]);
  assert.equal(getGlobalDispatcher(), previousDispatcher);
  if (slow) t.diagnostic(`Node ${process.version}: both transcripts returned after ${((performance.now() - started) / 1000).toFixed(3)}s.`);
  else {
    const canceled = AbortSignal.abort(new DOMException("Test canceled", "AbortError"));
    await assert.rejects(enrollVoice(abs, "sample-owner", canceled), { name: "AbortError" });
    await assert.rejects(whisper(abs, 60), { name: "TimeoutError" });
    await assert.rejects(whisper(abs, undefined, canceled), { name: "AbortError" });
  }
});
