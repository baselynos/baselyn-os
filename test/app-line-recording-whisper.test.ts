import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
const requests: Record<string, string>[] = [];
const phrase = { start: 0.2, end: 0.7, text: "We picked blue." };
let mode: "timed" | "ignores" | "rejects" = "timed";
const server = createServer(async (req, res) => {
  // The OS's quick readiness check before it waits on Whisper: this stand-in is up.
  if (req.method === "GET" && req.url === "/health") return res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
  const body = new Uint8Array(Buffer.concat(await Array.fromAsync(req)));
  const form = await new Request("http://127.0.0.1/transcribe", {
    method: "POST", headers: { "content-type": req.headers["content-type"]! }, body,
  }).formData();
  assert.ok(form.get("file") instanceof Blob);
  const options = Object.fromEntries([...form].flatMap(([name, value]) => typeof value === "string" ? [[name, value]] : []));
  requests.push(options);
  res.setHeader("content-type", "application/json");
  if (mode === "rejects" && Object.keys(options).length) {
    return res.writeHead(422).end(JSON.stringify({ detail: "Unexpected form fields" }));
  }
  res.end(JSON.stringify(mode === "timed" && options.segments === "true"
    ? { text: phrase.text, segments: [phrase] } : { text: phrase.text }));
}).listen(0, "127.0.0.1");
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(box.dir, { recursive: true, force: true });
});
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
configure(box, (cfg) => {
  cfg.features = { appLine: true };
  cfg.content.whisper = { url: `http://127.0.0.1:${address.port}` };
});
useSandbox(box);
delete process.env.BWOS_WHISPER_URL;

const { makeRecordings } = await import("../server/app-line/recordings.ts");
const { CHUNK, makeFiles } = await import("../server/app-line/files.ts");
const { transcribeAudio } = await import("../server/app-line/whisper.ts");
const audio = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1:sample_rate=16000",
  "-c:a", "aac", "-f", "adts", "pipe:1"]);
const options = { segments: "true", vad: "true", batch_size: "4" };

async function record(seconds = 1, bytes = audio) {
  const events = new EventEmitter(), owner = "fixture-phone";
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const recordings = makeRecordings(join(box.dir, "data", "app-line"), files, (event) => events.emit(event.e), async () => "sample-owner");
  const { recording, transfer } = recordings.begin(owner, { started: "2026-11-30T12:00:00Z",
    format: { codec: "aac-adts", sampleRate: 16_000, channels: 1, bitrate: 24_000 } });
  for (let at = 0, seq = 0; at < bytes.length; at += CHUNK, seq++) {
    recordings.chunk(owner, transfer, seq, bytes.subarray(at, at + CHUNK));
  }
  recordings.end(owner, { recording, seconds });
  for (;;) {
    const result = recordings.get(owner, recording);
    if (result.recording.state !== "working") {
      assert.equal(result.recording.state, "ready");
      return result;
    }
    await once(events, "rec.changed");
  }
}

test("plain recordings request batched Whisper and keep the service's timed lines", { timeout: 10_000 }, async () => {
  mode = "timed";
  requests.length = 0;
  const { segments } = await record();
  assert.deepEqual(requests, [options]);
  assert.deepEqual(segments, [{ t0: phrase.start, t1: phrase.end, speaker: "you", text: phrase.text, marked: false }]);
});

test("long parts give other Whisper callers a turn and keep one recording timeline", { timeout: 30_000 }, async () => {
  mode = "timed";
  requests.length = 0;
  const boundary = 32 * 60, seconds = boundary + 2;
  const silence = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono",
    "-t", String(seconds), "-c:a", "aac", "-f", "adts", "pipe:1"]);
  const { segments } = await record(seconds, silence);
  assert.deepEqual(requests, [options, options]);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].t0, phrase.start);
  assert.ok(Math.abs(segments[1].t0 - (boundary + phrase.start)) < 0.1);
  assert.ok(Math.abs(segments[1].t1 - (boundary + phrase.end)) < 0.1);
});

test("plain recordings keep text when an old Whisper ignores the options", { timeout: 10_000 }, async () => {
  mode = "ignores";
  requests.length = 0;
  const { segments } = await record();
  assert.deepEqual(requests, [options]);
  assert.deepEqual(segments, [{ t0: 0, t1: 1, speaker: "you", text: phrase.text, marked: false }]);
});

test("plain recordings retry without options when an old Whisper rejects them", { timeout: 10_000 }, async () => {
  mode = "rejects";
  requests.length = 0;
  const { segments } = await record();
  assert.deepEqual(requests, [options, {}]);
  assert.deepEqual(segments, [{ t0: 0, t1: 1, speaker: "you", text: phrase.text, marked: false }]);
  // The phone's dictation path shares this adapter but sends only the original file field.
  const sample = join(box.dir, "sample.aac");
  writeFileSync(sample, audio);
  const short = await transcribeAudio(sample, 60_000);
  assert.equal(short.text, phrase.text);
  assert.deepEqual(requests, [options, {}, {}]);
});
