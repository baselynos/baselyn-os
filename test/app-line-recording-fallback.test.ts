import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
const stub = "http://127.0.0.1:9";
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.features = { appLine: true };
  cfg.appLine = { transcript: `${stub}/voice` };
  cfg.hermes = { api: stub, profiles: [{ id: "fixture", name: "Sample Helper" }] };
});
useSandbox(box);
process.env.BWOS_WHISPER_URL = `${stub}/whisper`;
process.env.HERMES_KEY_FIXTURE = "fixture-helper-key";
after(() => rmSync(box.dir, { recursive: true, force: true }));

const { makeRecordings } = await import("../server/app-line/recordings.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { setRecordingHelper, setSummaries } = await import("../server/app-line/recording-settings.ts");
const audio = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", "-f", "adts", "pipe:1"]);
const lineDir = join(box.dir, "data", "app-line");
const phone = "fixture-phone";
const transcript = "Sample transcript from Whisper.";
const warning = "[app-line] Could not use voice recognition. Falling back to plain transcription.";
const refuse = () => Response.json({ detail: "The recording is longer than the allowed limit." }, { status: 413 });

function record(t: TestContext, voice: () => Response, whisper = () => Response.json({ text: transcript })) {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = String(url).slice(stub.length);
    assert.equal(url, stub + path);
    // The services' quick readiness checks: these stand-ins have none (404), so the usual upload goes ahead.
    if (path === "/voice/health" || path === "/whisper/health") return new Response(null, { status: 404 });
    calls.push(path);
    if (path === "/voice/transcribe") return voice();
    if (path === "/whisper/transcribe") return whisper();
    assert.equal(path, "/p/fixture/v1/chat/completions");
    assert.ok(String(init.body).includes(transcript), "the notes helper receives the fallback transcript");
    return Response.json({ choices: [{ message: { content: '{"summary":"Sample recording notes.","todos":[]}' } }] });
  });
  const warn = t.mock.method(console, "warn", () => {});
  const events = new EventEmitter();
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const recordings = makeRecordings(lineDir, files, (event) => events.emit(event.e), async () => "sample-owner");
  const { recording, transfer } = recordings.begin(phone, { started: "2026-11-30T12:00:00Z",
    format: { codec: "aac-adts", sampleRate: 44100, channels: 1, bitrate: 64000 } });
  recordings.chunk(phone, transfer, 0, audio);
  recordings.finish(phone, transfer);
  recordings.end(phone, { recording, seconds: 1 });
  const changed = () => once(events, "rec.changed");
  const read = () => recordings.get(phone, recording);
  const finished = async () => {
    let result = read();
    while (result.recording.state === "working") { await changed(); result = read(); }
    return result;
  };
  const stored = () => JSON.parse(readFileSync(join(lineDir, "recordings", recording, "recording.json"), "utf8"));
  return { calls, changed, read, finished, stored, warn };
}

test("voice refusal falls back to a ready Whisper transcript and records the fallback", { timeout: 10_000 }, async (t) => {
  setRecordingHelper("fixture");
  setSummaries(true);
  t.after(() => setSummaries(false));
  const run = record(t, refuse);
  const result = await run.finished();
  assert.equal(result.recording.state, "ready");
  assert.deepEqual(result.recording.speakers, [{ id: "you", label: "You", kind: "you", guess: null, sure: false }]);
  assert.deepEqual(result.segments, [{ t0: 0, t1: 1, speaker: "you", text: transcript, marked: false }]);
  assert.equal(run.stored().transcriptFallback, true);
  assert.equal(result.recording.summary, "Sample recording notes.");
  assert.deepEqual(run.calls, ["/voice/transcribe", "/whisper/transcribe", "/p/fixture/v1/chat/completions"]);
  assert.deepEqual(run.warn.mock.calls.map((call) => call.arguments), [[warning]]);
});

test("a busy voice service queues a 15-second retry without using Whisper", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const timer = t.mock.method(globalThis, "setTimeout");
  const speaker = { id: "owner", label: "You", kind: "you", guess: null, sure: true };
  const segment = { t0: 0, t1: 1, speaker: "owner", text: "Sample transcript from voice recognition.", marked: false };
  let busy = true;
  const run = record(t, () => busy ? new Response(null, { status: 409 }) : Response.json({ speakers: [speaker], segments: [segment] }));
  await run.changed();
  assert.equal(run.read().recording.state, "working");
  assert.deepEqual(run.calls, ["/voice/transcribe"]);
  // (the other timers are the recording's home deadline and the readiness check's five seconds)
  assert.deepEqual(timer.mock.calls.map((call) => call.arguments[1]).filter((ms) => ms === 15_000), [15_000]);
  busy = false;
  t.mock.timers.tick(15_000);
  const result = await run.finished();
  assert.equal(result.recording.state, "ready");
  assert.deepEqual(result.recording.speakers, [speaker]);
  assert.deepEqual(result.segments, [segment]);
  assert.equal(run.stored().transcriptFallback, undefined);
  assert.deepEqual(run.calls, ["/voice/transcribe", "/voice/transcribe"]);
  assert.equal(run.warn.mock.callCount(), 0);
});

test("the recording fails when both the voice service and Whisper fail", { timeout: 10_000 }, async (t) => {
  t.mock.method(console, "error", () => {});
  const run = record(t, refuse, () => new Response(null, { status: 503 }));
  const result = await run.finished();
  assert.equal(result.recording.state, "failed");
  assert.deepEqual(result.segments, []);
  assert.deepEqual(run.calls, ["/voice/transcribe", "/whisper/transcribe"]);
  assert.deepEqual(run.warn.mock.calls.map((call) => call.arguments), [[warning]]);
});

const voiceFailures: [string, () => Response][] = [
  ["a network error", () => { throw new TypeError("fetch failed"); }],
  ["a timeout", () => { throw new DOMException("The request timed out", "TimeoutError"); }],
  ["an abort", () => { throw new DOMException("The request was aborted", "AbortError"); }],
  ["an unreadable answer", () => new Response("not JSON")],
  ["an invalid transcript", () => Response.json({ speakers: [], segments: [{ text: "Missing timing and speaker" }] })],
];
for (const [failure, voice] of voiceFailures) test(`voice service with ${failure} falls back to Whisper`, { timeout: 10_000 }, async (t) => {
  const run = record(t, voice);
  const result = await run.finished();
  assert.equal(result.recording.state, "ready");
  assert.equal(result.segments[0]?.text, transcript);
  assert.equal(run.stored().transcriptFallback, true);
  assert.deepEqual(run.calls, ["/voice/transcribe", "/whisper/transcribe"]);
});
