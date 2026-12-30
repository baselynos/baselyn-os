// A local stand-in only. No user environment, external request, live pick or real reply.
import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { sandbox, configure, useSandbox } from "./helpers.ts";

test("private playback always requests Heart at home and refuses any fallback or redirect", async t => {
  const box = await sandbox();
  t.after(() => rmSync(box.dir, { recursive: true, force: true }));
  let mode = "ok";
  const calls: unknown[] = [];
  const fixtures = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400)]);
  const service = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    calls.push([req.method, req.url, raw ? JSON.parse(raw) : null]);
    if (req.url !== "/speak") return void res.end("no second request");
    if (mode === "redirect") return void res.writeHead(307, { location: "/elsewhere" }).end();
    if (mode === "refused") return void res.writeHead(400).end(JSON.stringify({ error: "private words here" }));
    res.setHeader("content-type", mode === "json" ? "application/json" : "audio/mpeg");
    if (mode !== "absent") res.setHeader("x-voice", mode === "different" ? "other" : "af_heart");
    if (mode === "fallback") res.setHeader("x-fallback", "no-room");
    if (mode === "asked") res.setHeader("x-voice-asked", "somebody");
    res.end(mode === "garbage" ? Buffer.alloc(410) : mode === "large" ? Buffer.alloc(2_000_001) : fixtures);
  });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  t.after(() => { service.closeAllConnections(); service.close(); });
  const addr = service.address();
  assert(addr && typeof addr === "object");
  const url = "http://127.0.0.1:" + addr.port;
  configure(box, cfg => { cfg.speech = { url, voice: "xai_eve" }; });
  useSandbox(box);
  delete process.env.BWOS_SPEECH_URL;
  const { privateHeart } = await import("../server/speech.ts");
  const { config } = await import("../server/config.ts");
  assert.equal(config.speech.voice, "xai_eve");
  const play = () => privateHeart("private words here", new AbortController().signal);
  assert.deepEqual(await play(), fixtures);
  for (mode of ["different", "absent", "redirect", "fallback", "asked", "refused", "json", "garbage", "large"]) {
    await assert.rejects(play(), { message: "Heart is unavailable. Read the reply in chat." });
  }
  assert.equal(calls.length, 10);
  for (const call of calls) {
    assert.deepEqual(call, ["POST", "/speak", { text: "private words here", voice: "af_heart", speed: 1, format: "mp3" }]);
  }
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(privateHeart("private words here", stop.signal));
  await assert.rejects(privateHeart(" ".repeat(5), new AbortController().signal));
  await assert.rejects(privateHeart("a".repeat(1801), new AbortController().signal));
  for (const extra of ["/other", "?next=other", "#fragment"]) {
    Object.assign(config.speech, { url: url + extra });
    await assert.rejects(play());
  }
  assert.equal(calls.length, 10);
});
