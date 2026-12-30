// Phone recordings that couldn't be transcribed (the owner's 31-minute recording, 2026-12-02: the audio reached the OS whole,
// home transcription was down, and only hand-edited JSON could start it again): Try again from the phone or the OS, the
// OS's own four tries, and xAI as the fallback when home can't listen. Loopback stand-ins only: no real sign-in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { createServer as createTcp } from "node:net";
import { join } from "node:path";
import { after, beforeEach, test, type TestContext } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
const hermes = join(box.dir, "fake-hermes");
const python = execFileSync("python3", ["-I", "-B", "-c", "import sys; print(sys.executable)"], { encoding: "utf8", timeout: 5_000 }).trim();
for (const name of ["hermes_cli", "agent", "tools"]) {
  mkdirSync(join(hermes, name), { recursive: true });
  writeFileSync(join(hermes, name, "__init__.py"), "");
}
writeFileSync(join(hermes, "hermes_cli", "auth_xai.py"), `
def resolve_xai_oauth_runtime_credentials(force_refresh=False):
    return {"provider": "xai-oauth", "api_key": "fixture-fresh" if force_refresh else "fixture-token"}
`);

const room = { id: "home-speaker", label: "Person 1", kind: "room", guess: null, sure: false };
const atHome = { speakers: [room], segments: [{ t0: 0, t1: 1, speaker: room.id, text: "At home.", marked: false }] };
let homeStatus = 200, whisperStatus = 200, xaiStatus = 200;
// xAI's sign-in check before an upload (a made-up clip id: 404 means the sign-in was taken), kept apart from `calls`.
let checkStatus = (_auth?: string) => 404;
// The home services' own readiness checks (GET /health), kept apart from `calls`. 404: no such check (the default).
let health: Record<string, number | "hang" | string | object> = {};
const probes: string[] = [];
const calls: string[] = [], held: ServerResponse[] = [], checks: (string | undefined)[] = [], sent: (string | undefined)[] = [];
const stub = createServer(async (req, res) => {
  const answer = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url === "/home/health" || req.url === "/whisper/health") {
    probes.push(req.url);
    const reply = health[req.url];
    if (reply === "hang") { held.push(res); return; }
    if (typeof reply === "number") return answer(reply, {});
    return res.writeHead(200, { "content-type": "application/json" }).end(typeof reply === "string" ? reply : JSON.stringify(reply));
  }
  if (/^\/v1\/videos\/[0-9a-f-]{36}$/.test(req.url!)) {
    req.resume();
    checks.push(req.headers.authorization);
    return answer(checkStatus(req.headers.authorization), {});
  }
  calls.push(req.url!);
  if (req.url === "/v1/stt") sent.push(req.headers.authorization);
  if (!await Array.fromAsync(req).then(() => true, () => false)) return; // the OS gave up on it mid-send
  if (req.url === "/home/transcribe" && homeStatus === 0) { held.push(res); return; } // left open: home is still at it
  if (req.url === "/home/transcribe") return answer(homeStatus, homeStatus === 200 ? atHome : {});
  if (req.url === "/whisper/transcribe") return answer(whisperStatus, whisperStatus === 200 ? { text: "From Whisper." } : {});
  if (req.url !== "/v1/stt") return res.writeHead(404).end();
  if (xaiStatus === 0) { held.push(res); return; } // left open: the send is still on its way
  return answer(xaiStatus, { text: "From xAI.", duration: 1, words: [{ text: "From", start: 0, end: 0.4, speaker: 0 }, { text: "xAI.", start: 0.4, end: 1, speaker: 0 }] });
}).listen(0, "127.0.0.1");
after(() => {
  stub.closeAllConnections();
  stub.close();
  rmSync(box.dir, { recursive: true, force: true });
});
await once(stub, "listening");
const origin = `http://127.0.0.1:${(stub.address() as { port: number }).port}`;
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.features = { appLine: true };
  cfg.appLine = { transcript: origin + "/home" };
  cfg.studio.video = { xai: { python, hermes } };
  cfg.content.whisper = { url: origin + "/whisper" };
});
useSandbox(box);
Object.assign(process.env, { BWOS_XAI_HEAR_HELPER: join(import.meta.dirname, "fixtures", "fake-xai-hear.py"), FAKE_XAI_HEAR_URL: origin });
delete process.env.BWOS_WHISPER_URL;
delete process.env.BWOS_TOKEN;
const { config } = await import("../server/config.ts");
const { BUSY_LIMIT, RETRY_AFTER, homeDeadline, makeRecordings } = await import("../server/app-line/recordings.ts");
const { CHUNK, makeFiles } = await import("../server/app-line/files.ts");
const { LineFailure } = await import("../server/app-line/shared.ts");
const { setXaiWhenHomeDown } = await import("../server/app-line/recording-settings.ts");

const audio = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=16000",
  "-c:a", "aac", "-f", "adts", "pipe:1"], { timeout: 25_000 });
const phone = "fixture-phone", other = "another-phone";
let dirs = 0;
const quiet = (t: TestContext) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
};

function recorder(dir: string) {
  const events = new EventEmitter();
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const store = makeRecordings(dir, files, (event) => events.emit(event.e, event), async () => "sample-home-owner");
  const until = async (id: string, state: string) => {
    while (store.get(phone, id).recording.state !== state) await once(events, "rec.changed");
    return store.get(phone, id);
  };
  return { store, events, until };
}
function record(dir = join(box.dir, "data", "line-" + ++dirs), secs = 1) {
  const run = recorder(dir);
  const { recording: id, transfer } = run.store.begin(phone, { started: "2026-12-02T08:00:00Z",
    format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  for (let at = 0, seq = 0; at < audio.length; at += CHUNK, seq++) run.store.chunk(phone, transfer, seq, audio.subarray(at, at + CHUNK));
  run.store.finish(phone, transfer);
  const file = join(dir, "recordings", id, "recording.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  run.store.end(phone, { recording: id, seconds: secs });
  return { ...run, id, dir, file, saved, transfer };
}
const refused = (kind: string, words: RegExp) => (error: unknown) =>
  error instanceof LineFailure && error.kind === kind && words.test(error.message);
const near = (at: string | undefined, ms: number) => {
  assert.ok(at, "a next try is planned");
  const off = Date.parse(at) - Date.now() - ms;
  assert.ok(Math.abs(off) < 5_000, `the next try is ${ms} ms away (off by ${off})`);
};

beforeEach(() => {
  config.appLine.recordingTranscript = "home";
  setXaiWhenHomeDown(false);
  calls.length = checks.length = sent.length = probes.length = 0;
  homeStatus = whisperStatus = xaiStatus = 200;
  checkStatus = () => 404;
  health = { "/home/health": 404, "/whisper/health": 404 };
  config.appLine.transcript = origin + "/home";
});
const turn = () => new Promise((done) => setImmediate(done));
async function settle() { for (const res of held.splice(0)) res.destroy(); for (let i = 0; i < 20; i++) await turn(); }

test("home gets a deadline sized to the recording, never over the 45 minutes it had", () => {
  assert.equal(homeDeadline(60), 10 * 60_000 + 30_000);
  assert.equal(homeDeadline(31 * 60), 10 * 60_000 + 15.5 * 60_000);
  assert.equal(homeDeadline(3 * 60 * 60), 45 * 60_000);
  assert.deepEqual(RETRY_AFTER, [10 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000]);
});

test("plain home transcription is handed the recording's deadline", { timeout: 15_000 }, async () => {
  homeStatus = 503;
  const signals: (AbortSignal | undefined)[] = [];
  const dir = join(box.dir, "data", "line-deadline");
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const events = new EventEmitter();
  const store = makeRecordings(dir, files, (event) => events.emit(event.e), async () => "sample-home-owner", async (_parts, signal) => {
    signals.push(signal);
    return { speakers: [], segments: [] };
  });
  const { recording, transfer } = store.begin(phone, { started: "2026-12-02T08:00:00Z", format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  store.chunk(phone, transfer, 0, audio);
  store.finish(phone, transfer);
  store.end(phone, { recording, seconds: 1 });
  while (store.get(phone, recording).recording.state === "working") await once(events, "rec.changed");
  assert.equal(signals.length, 1);
  assert.ok(signals[0] instanceof AbortSignal && !signals[0].aborted);
});

test("Try again is the recording's own phone's, only for a failed recording whose audio is still here", { timeout: 30_000 }, async (t) => {
  quiet(t);
  homeStatus = whisperStatus = 503;
  const run = record();
  const failed = await run.until(run.id, "failed");
  near(failed.recording.retryAt, RETRY_AFTER[0]);
  assert.equal(run.saved().autoRetries, undefined);
  // Another paired device on this OS can list and view finished/failed recordings, while active uploads stay locked.
  assert.equal(run.store.list(other, {}).recordings.some((r) => r.id === run.id), true);
  const live = run.store.begin(phone, { started: "2026-12-02T09:00:00Z", format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  assert.throws(() => run.store.end(other, { recording: live.recording, seconds: 1 }), refused("not-found", /phone that started it/));
  assert.equal(run.store.list(other, {}).recordings.some((r) => r.id === live.recording), false);
  assert.equal(run.saved().recording.state, "failed");

  homeStatus = 200;
  const changed = once(run.events, "rec.changed");
  assert.deepEqual(run.store.retry(phone, run.id), {});
  const [event] = await changed as [{ p: { recording: { state: string; retryAt?: string } } }];
  assert.equal(event.p.recording.state, "working");
  assert.equal(event.p.recording.retryAt, undefined);
  assert.throws(() => run.store.retry(phone, run.id), refused("busy", /^It's already being worked on\.$/));
  const ready = await run.until(run.id, "ready");
  assert.deepEqual(ready.segments, atHome.segments);
  assert.equal(ready.recording.retryAt, undefined);
  const stored = run.saved();
  assert.equal(stored.autoRetries, undefined);
  assert.equal(stored.retryAt, undefined);
  assert.throws(() => run.store.retry(phone, run.id), refused("failed", /^This recording already finished\.$/));

  homeStatus = 503;
  const gone = record();
  await gone.until(gone.id, "failed");
  rmSync(join(gone.dir, "recordings", gone.id, gone.transfer), { recursive: true });
  assert.throws(() => gone.store.retry(phone, gone.id), refused("not-found", /^The audio for this recording is no longer on your OS\.$/));
  assert.equal(gone.saved().retryAt, undefined, "a recording with nothing to listen to plans no more tries");
  assert.equal(gone.saved().recording.state, "failed");

  // The OS's own page (Settings → Phones → View recordings) has no phone to check: it's the owner's.
  const web = record();
  await web.until(web.id, "failed");
  homeStatus = 200;
  web.store.browserRetry(web.id);
  assert.deepEqual((await web.until(web.id, "ready")).segments, atHome.segments);
});

test("the OS tries again by itself at 10 min, 30 min, 2 h and 6 h, then stops; Try again starts the count over", { timeout: 60_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = whisperStatus = 503;
  const run = record();
  await run.until(run.id, "failed");
  for (const [made, wait] of RETRY_AFTER.entries()) {
    const stored = run.saved();
    assert.equal(stored.autoRetries ?? 0, made);
    near(stored.retryAt, wait);
    assert.equal(run.store.get(phone, run.id).recording.retryAt, stored.retryAt);
    const home = calls.filter((c) => c === "/home/transcribe").length;
    t.mock.timers.tick(wait - 60_000);
    assert.equal(run.saved().recording.state, "failed", "nothing runs before the time");
    t.mock.timers.tick(60_000);
    await run.until(run.id, "failed");
    assert.equal(calls.filter((c) => c === "/home/transcribe").length, home + 1);
  }
  const done = run.saved();
  assert.equal(done.autoRetries, 4);
  assert.equal(done.retryAt, undefined);
  assert.equal(run.store.get(phone, run.id).recording.retryAt, undefined);
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.equal(calls.filter((c) => c === "/home/transcribe").length, 5, "four tries after the first, then no more");

  run.store.retry(phone, run.id);
  assert.equal(run.saved().autoRetries, 0);
  await run.until(run.id, "failed");
  near(run.saved().retryAt, RETRY_AFTER[0]);
  assert.deepEqual(calls.filter((c) => c === "/v1/stt"), [], "with the switch off nothing goes to xAI");
});

test("a try that came due while the OS was off runs when it starts; a later one keeps its time", { timeout: 30_000 }, async (t) => {
  quiet(t);
  homeStatus = whisperStatus = 503;
  const dir = join(box.dir, "data", "line-restart");
  const due = record(dir);
  await due.until(due.id, "failed");
  const later = record(dir);
  await later.until(later.id, "failed");
  const planned = new Date(Date.now() + 60 * 60_000).toISOString();
  writeFileSync(due.file, JSON.stringify({ ...due.saved(), retryAt: new Date(Date.now() - 60_000).toISOString(), autoRetries: 2 }));
  writeFileSync(later.file, JSON.stringify({ ...later.saved(), retryAt: planned, autoRetries: 1 }));
  homeStatus = 200;
  calls.length = 0;
  const restarted = recorder(dir);
  restarted.store.resume();
  assert.deepEqual((await restarted.until(due.id, "ready")).segments, atHome.segments);
  assert.equal(due.saved().autoRetries, undefined);
  assert.equal(due.saved().retryAt, undefined);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(later.saved().recording.state, "failed");
  assert.equal(later.saved().retryAt, planned);
  assert.equal(later.saved().autoRetries, 1);
  assert.deepEqual(calls, ["/home/transcribe"]);
});

test("home down: voice, then Whisper, then xAI once, marked as the fallback", { timeout: 30_000 }, async () => {
  setXaiWhenHomeDown(true);
  homeStatus = whisperStatus = 503;
  const run = record();
  const ready = await run.until(run.id, "ready");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe", "/v1/stt"]);
  assert.equal(ready.segments[0].text, "From xAI.");
  assert.equal(run.saved().transcriptBy, "xai-fallback");
  assert.equal(run.saved().xaiFallbackPending, undefined);
  assert.equal("transcriptBy" in ready.recording, false, "the phone never sees the internal mark");
  assert.equal(ready.recording.retryAt, undefined);

  // Home working again: home writes it, and xAI isn't asked.
  calls.length = 0;
  homeStatus = whisperStatus = 200;
  const home = record();
  assert.deepEqual((await home.until(home.id, "ready")).segments, atHome.segments);
  assert.deepEqual(calls, ["/home/transcribe"]);
  assert.equal(home.saved().transcriptBy, undefined);
});

test("xAI failing as the fallback fails the recording with a try planned; the switch off keeps it at home", { timeout: 30_000 }, async (t) => {
  quiet(t);
  setXaiWhenHomeDown(true);
  homeStatus = whisperStatus = xaiStatus = 503;
  const run = record();
  const failed = await run.until(run.id, "failed");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe", "/v1/stt"]);
  near(failed.recording.retryAt, RETRY_AFTER[0]);
  assert.equal(run.saved().xaiFallbackPending, undefined);

  calls.length = 0;
  setXaiWhenHomeDown(false);
  const off = record();
  await off.until(off.id, "failed");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe"]);
});

test("with xAI as the source, a failure there and at home is one send to xAI, never a second", { timeout: 30_000 }, async (t) => {
  quiet(t);
  setXaiWhenHomeDown(true);
  config.appLine.recordingTranscript = "xai";
  homeStatus = whisperStatus = xaiStatus = 503;
  const run = record();
  await run.until(run.id, "failed");
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe", "/whisper/transcribe"]);
});

test("a restart while the fallback is with xAI stays at home and never sends again", { timeout: 30_000 }, async (t) => {
  quiet(t);
  setXaiWhenHomeDown(true);
  homeStatus = whisperStatus = 503;
  xaiStatus = 0;
  const run = record();
  while (!calls.includes("/v1/stt")) await new Promise((done) => setTimeout(done, 20));
  assert.equal(run.saved().recording.state, "working");
  assert.equal(run.saved().xaiFallbackPending, true);
  const restarted = recorder(run.dir);
  restarted.store.resume();
  await restarted.until(run.id, "failed");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe", "/v1/stt", "/home/transcribe", "/whisper/transcribe"]);
  // Let the first run's send go and wait for it to end, so it can't reach into another test.
  for (const res of held.splice(0)) res.destroy();
  await run.until(run.id, "failed");
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(calls.filter((c) => c === "/v1/stt").length, 1);
});

test("with xAI as the source, a restart while the audio is with xAI goes home and never sends it again", { timeout: 30_000 }, async (t) => {
  quiet(t);
  config.appLine.recordingTranscript = "xai";
  xaiStatus = 0;
  const run = record();
  while (!calls.includes("/v1/stt")) await new Promise((done) => setTimeout(done, 20));
  assert.equal(run.saved().recording.state, "working");
  assert.equal(run.saved().xaiFallbackPending, true, "the mark is on disk before the audio goes");
  const restarted = recorder(run.dir);
  restarted.store.resume();
  assert.deepEqual((await restarted.until(run.id, "ready")).segments, atHome.segments);
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe"]);
  assert.equal(run.saved().transcriptFallback, true);
  for (const res of held.splice(0)) res.destroy();
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(calls.filter((c) => c === "/v1/stt").length, 1);
});

test("xAI's sign-in is checked, and refreshed, before the audio goes; a 401 on the upload is never a second upload", { timeout: 30_000 }, async (t) => {
  quiet(t);
  config.appLine.recordingTranscript = "xai";
  checkStatus = (auth) => auth === "Bearer fixture-token" ? 401 : 404;
  const run = record();
  assert.equal((await run.until(run.id, "ready")).segments[0].text, "From xAI.");
  assert.deepEqual(checks, ["Bearer fixture-token", "Bearer fixture-fresh"]);
  assert.deepEqual(sent, ["Bearer fixture-fresh"], "one upload, with the refreshed sign-in");

  calls.length = checks.length = sent.length = 0;
  checkStatus = () => 404;
  xaiStatus = 401;
  const refused = record();
  assert.deepEqual((await refused.until(refused.id, "ready")).segments, atHome.segments);
  assert.deepEqual(sent, ["Bearer fixture-token"], "xAI turning the upload away is the end of it for this try");
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe"]);

  // A check that says nothing useful (xAI busy, a plan answer) doesn't stop the upload.
  calls.length = checks.length = sent.length = 0;
  checkStatus = () => 503;
  xaiStatus = 200;
  const unsure = record();
  assert.equal((await unsure.until(unsure.id, "ready")).segments[0].text, "From xAI.");
  assert.deepEqual(sent, ["Bearer fixture-token"]);
});

test("home's voice service and plain Whisper share one deadline for the recording, not one each", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = 0; // the voice service takes the audio and never answers
  const signals: AbortSignal[] = [];
  const dir = join(box.dir, "data", "line-shared-deadline");
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const events = new EventEmitter();
  const store = makeRecordings(dir, files, (event) => events.emit(event.e), async () => "sample-home-owner", async (_parts, signal) => {
    signals.push(signal!);
    return { speakers: [], segments: [] };
  });
  const { recording, transfer } = store.begin(phone, { started: "2026-12-02T08:00:00Z", format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  store.chunk(phone, transfer, 0, audio);
  store.finish(phone, transfer);
  store.end(phone, { recording, seconds: 31 * 60 });
  while (!calls.includes("/home/transcribe")) await turn();
  t.mock.timers.tick(homeDeadline(31 * 60));
  while (store.get(phone, recording).recording.state === "working") await once(events, "rec.changed");
  const failed = store.get(phone, recording).recording;
  assert.equal(failed.state, "failed");
  assert.equal(signals.length, 0, "the deadline was spent on the voice service: Whisper doesn't get a fresh one");
  assert.deepEqual(calls, ["/home/transcribe"]);
  near(failed.retryAt, RETRY_AFTER[0]);
  await settle();
});

test("a voice service whose check is slow still gets the upload; one that refuses the connection is passed over at once", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  // Connected, no answer in time: that says nothing (a busy home can be slow), so home's upload is still tried
  // (build 10 review, 2026-12-02: only a connection that can't be made is down).
  health["/home/health"] = "hang";
  const run = record();
  while (!probes.includes("/home/health")) await turn();
  t.mock.timers.tick(5_000);
  assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments);
  assert.deepEqual(calls, ["/home/transcribe"]);
  assert.equal(run.saved().transcriptFallback, undefined);
  await settle();

  calls.length = probes.length = 0;
  const closed = createTcp().listen(0, "127.0.0.1");
  await once(closed, "listening");
  config.appLine.transcript = `http://127.0.0.1:${(closed.address() as { port: number }).port}/home`;
  closed.close();
  const refused = record();
  assert.equal((await refused.until(refused.id, "ready")).segments[0].text, "From Whisper.");
  assert.deepEqual(calls, ["/whisper/transcribe"], "the audio never went to the voice service");
  assert.equal(refused.saved().transcriptFallback, true);
});

test("a gateway's 502 in front of plain Whisper isn't down: Whisper still gets the audio before any xAI", { timeout: 15_000 }, async (t) => {
  quiet(t);
  setXaiWhenHomeDown(true);
  homeStatus = 503;
  health["/whisper/health"] = 502; // the tunnel in front of it: unsure, so Whisper still gets the audio
  const run = record();
  assert.equal((await run.until(run.id, "ready")).segments[0].text, "From Whisper.");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe"]);
});

test("a check that says busy keeps the recording waiting for the voice service, never down", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  for (const busy of [409, { ok: true, busy: true }]) {
    calls.length = probes.length = 0;
    health["/home/health"] = busy;
    const run = record();
    while (!run.saved().busySince) await once(run.events, "rec.changed");
    assert.equal(run.saved().recording.state, "working");
    assert.deepEqual(calls, [], "no audio is sent to a busy service, and Whisper isn't used");
    health["/home/health"] = { ok: true, busy: false };
    t.mock.timers.tick(15_000);
    assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments);
    assert.deepEqual(calls, ["/home/transcribe"]);
    assert.equal(run.saved().busySince, undefined);
    assert.equal(run.saved().transcriptFallback, undefined);
  }
});

test("a check the service doesn't have, or an odd answer to it, leaves the usual upload", { timeout: 15_000 }, async (t) => {
  quiet(t);
  for (const reply of [404, 405, 500, "not json", { ready: true }]) {
    calls.length = 0;
    health["/home/health"] = reply;
    health["/whisper/health"] = reply;
    const run = record();
    assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments, JSON.stringify(reply));
    assert.deepEqual(calls, ["/home/transcribe"], JSON.stringify(reply));
  }
});

test("a voice service busy for 30 minutes stops holding the recording: plain Whisper takes it", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = 409;
  const run = record();
  while (!run.saved().busySince) await once(run.events, "rec.changed");
  assert.deepEqual(calls, ["/home/transcribe"]);
  t.mock.timers.tick(15_000);
  while (calls.length < 2) await once(run.events, "rec.changed");
  assert.deepEqual(calls, ["/home/transcribe", "/home/transcribe"], "busy for a moment: asked again in 15 s");
  // The voice service has now been busy for longer than the bound (as if every 15 s since).
  writeFileSync(run.file, JSON.stringify({ ...run.saved(), busySince: new Date(Date.now() - BUSY_LIMIT - 1000).toISOString() }));
  t.mock.timers.tick(15_000);
  assert.equal((await run.until(run.id, "ready")).segments[0].text, "From Whisper.");
  assert.deepEqual(calls, ["/home/transcribe", "/home/transcribe", "/whisper/transcribe"]);
  assert.equal(run.saved().busySince, undefined);
  assert.equal(run.saved().transcriptFallback, true);
  assert.equal(BUSY_LIMIT, 30 * 60_000);
});

test("a replayed rec.end after the first one was taken changes nothing: no fresh try, no second timer", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = whisperStatus = 503;
  const run = record();
  const failed = await run.until(run.id, "failed");
  const before = run.saved();
  assert.deepEqual(run.store.end(phone, { recording: run.id, seconds: 1 }), {}, "the phone lost the first answer and sends it again");
  for (let i = 0; i < 20; i++) await turn();
  assert.equal(run.saved().recording.state, "failed", "a failed recording isn't started again by a replayed end");
  assert.equal(run.saved().retryAt, before.retryAt);
  assert.equal(calls.filter((c) => c === "/home/transcribe").length, 1);
  homeStatus = whisperStatus = 200;
  t.mock.timers.tick(Date.parse(failed.recording.retryAt!) - Date.now());
  await run.until(run.id, "ready");
  assert.equal(calls.filter((c) => c === "/home/transcribe").length, 2, "one planned try, not two");

  // Waiting on a busy voice service: a replayed end doesn't start a second round beside the planned one.
  calls.length = 0;
  homeStatus = 409;
  const busy = record();
  while (!busy.saved().busySince) await once(busy.events, "rec.changed");
  busy.store.end(phone, { recording: busy.id, seconds: 1 });
  for (let i = 0; i < 20; i++) await turn();
  assert.deepEqual(calls, ["/home/transcribe"]);
  t.mock.timers.tick(15_000);
  while (calls.length < 2) await once(busy.events, "rec.changed");
  for (let i = 0; i < 20; i++) await turn();
  assert.deepEqual(calls, ["/home/transcribe", "/home/transcribe"], "one round every 15 s");
  homeStatus = 200;
  t.mock.timers.tick(15_000);
  await busy.until(busy.id, "ready");
  assert.deepEqual(calls, ["/home/transcribe", "/home/transcribe", "/home/transcribe"]);
});

test("a planned try whose start can't be saved is planned again, never dropped", { timeout: 15_000 }, async (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = whisperStatus = 503;
  const run = record();
  const failed = await run.until(run.id, "failed");
  const folder = join(run.dir, "recordings", run.id);
  chmodSync(folder, 0o555);
  try {
    t.mock.timers.tick(Date.parse(failed.recording.retryAt!) - Date.now());
    for (let i = 0; i < 20; i++) await turn();
    assert.equal(run.saved().recording.state, "failed", "the try couldn't be saved, so it didn't start");
    assert.equal(calls.filter((c) => c === "/home/transcribe").length, 1);
  } finally { chmodSync(folder, 0o755); }
  homeStatus = 200;
  t.mock.timers.tick(60_000);
  assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments);
});

test("a failure whose next try can't be saved still gets its try", { timeout: 15_000 }, async (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  t.mock.method(console, "warn", () => {});
  const errors = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  homeStatus = 0;
  whisperStatus = 503;
  const run = record();
  // Held, not only asked: under load the upload can still be arriving when it's first counted, and nothing to let go
  // then leaves home holding it for good.
  while (!held.length) await turn();
  const folder = join(run.dir, "recordings", run.id);
  chmodSync(folder, 0o555);
  try {
    for (const res of held.splice(0)) res.destroy();
    // Wait for the save of the failure to have been refused.
    while (!errors.mock.calls.some((call) => /Could not save/.test(String(call.arguments[0])))) await turn();
    assert.equal(run.saved().recording.state, "working", "the failure couldn't be written down");
  } finally { chmodSync(folder, 0o755); }
  homeStatus = whisperStatus = 200;
  t.mock.timers.tick(RETRY_AFTER[0]);
  assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments);
});

test("a failure after xAI whose save didn't go through is a new try when its time comes: counted, and xAI's mark gone", { timeout: 20_000 }, async (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes anywhere");
  t.mock.method(console, "warn", () => {});
  const errors = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  setXaiWhenHomeDown(true);
  homeStatus = whisperStatus = 503;
  xaiStatus = 0; // xAI takes the audio and is still at it
  const run = record();
  while (!held.length) await turn(); // held by xAI (as above: not only asked)
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe", "/v1/stt"]);
  assert.equal(run.saved().xaiFallbackPending, true);
  const folder = join(run.dir, "recordings", run.id);
  chmodSync(folder, 0o555);
  try {
    xaiStatus = 503;
    for (const res of held.splice(0)) res.destroy(); // xAI fails, and the failure can't be written down
    while (!errors.mock.calls.some((call) => /Could not save/.test(String(call.arguments[0])))) await turn();
    assert.equal(run.saved().recording.state, "working");
    assert.equal(run.saved().xaiFallbackPending, true, "on disk it still looks like the try xAI had");
  } finally { chmodSync(folder, 0o755); }
  calls.length = 0;
  homeStatus = 0; // home holds the new try, so it can be looked at on disk
  xaiStatus = 200;
  t.mock.timers.tick(RETRY_AFTER[0]);
  while (!held.length) await turn();
  const started = run.saved();
  assert.equal(started.recording.state, "working");
  assert.equal(started.autoRetries, 1, "the new try is counted, and written down before it starts");
  assert.equal(started.xaiFallbackPending, undefined, "the last try's xAI mark doesn't carry over");
  homeStatus = whisperStatus = 503;
  for (const res of held.splice(0)) res.destroy();
  assert.equal((await run.until(run.id, "ready")).segments[0].text, "From xAI.", "the new try may use xAI once");
});

test("recordings over 60 minutes route straight to xAI for speaker separation, and fall back to plain Whisper if xAI fails", { timeout: 15_000 }, async (t) => {
  quiet(t);
  const run = record(undefined, 82 * 60);
  const done = await run.until(run.id, "ready");
  assert.equal(done.segments[0].text, "From xAI.");
  assert.deepEqual(calls, ["/v1/stt"], "over-60-min recording skips home voice cap and goes straight to xAI");
  assert.equal(run.saved().transcriptBy, "xai-over-60");
  assert.equal(run.saved().transcriptFallback, undefined);

  calls.length = 0;
  xaiStatus = 503;
  const fallback = record(undefined, 75 * 60);
  const doneFallback = await fallback.until(fallback.id, "ready");
  assert.equal(doneFallback.segments[0].text, "From Whisper.");
  assert.deepEqual(calls, ["/v1/stt", "/whisper/transcribe"], "failed xAI falls back straight to plain Whisper, skipping doomed home voice call");
  assert.equal(fallback.saved().transcriptFallback, true);
});

test("redo speakers re-transcribes a finished recording (even after edits) and honors a source override", { timeout: 15_000 }, async (t) => {
  quiet(t);
  const run = record();
  assert.deepEqual((await run.until(run.id, "ready")).segments, atHome.segments);
  await turn();
  assert.deepEqual(calls, ["/home/transcribe"]);
  // Simulate an earlier manual speaker edit so editedVersion is set.
  run.store.name(phone, { recording: run.id, speaker: atHome.speakers[0].id, name: "Bruce" });
  assert.ok(run.saved().editedVersion !== undefined);
  // Plain retry without redo still refuses a finished recording.
  assert.throws(() => run.store.retry(phone, run.id), refused("failed", /^This recording already finished\.$/));

  calls.length = 0;
  run.store.retry(phone, run.id, { redo: true, source: "xai" });
  const redone = await run.until(run.id, "ready");
  assert.equal(redone.segments[0].text, "From xAI.");
  assert.deepEqual(calls, ["/v1/stt"]);
  assert.equal(run.saved().transcriptBy, "xai-redo");
  assert.equal(run.saved().retrySource, undefined, "one-run override is cleared after finishing");
});

test("single-part AAC stays M4A, rec.get reuses the audio transfer id, and multi-part xAI sends one joined file", { timeout: 20_000 }, async (t) => {
  quiet(t);
  const single = record();
  await single.until(single.id, "ready");
  assert.equal(single.saved().audio, "audio.m4a", "single-part AAC remuxes to M4A instead of doubling into MP3");
  const firstGet = single.store.get(phone, single.id);
  const secondGet = single.store.get(phone, single.id);
  assert.ok(firstGet.audio, "audio transfer id is returned");
  assert.equal(secondGet.audio, firstGet.audio, "repeated rec.get reuses the same download transfer id");

  // Two-part in-person recording on xAI: joins to audio.mp3 and calls xAI ONCE so speakers don't split across parts.
  calls.length = 0;
  config.appLine.recordingTranscript = "xai";
  const dir = join(box.dir, "data", "line-" + ++dirs);
  const multi = recorder(dir);
  const b = multi.store.begin(phone, { started: "2026-12-02T08:00:00Z",
    format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  for (let at = 0, seq = 0; at < audio.length; at += CHUNK, seq++) multi.store.chunk(phone, b.transfer, seq, audio.subarray(at, at + CHUNK));
  multi.store.finish(phone, b.transfer);
  const p2 = multi.store.part(phone, { recording: b.recording, kind: "in-person", started: "2026-12-02T08:00:05Z", offset: 1, gap: { from: 1, to: 5, why: "paused" } });
  for (let at = 0, seq = 0; at < audio.length; at += CHUNK, seq++) multi.store.chunk(phone, p2.transfer, seq, audio.subarray(at, at + CHUNK));
  multi.store.finish(phone, p2.transfer);
  multi.store.end(phone, { recording: b.recording, seconds: 2 });
  const done = await multi.until(b.recording, "ready");
  assert.equal(done.segments[0].text, "From xAI.");
  assert.deepEqual(calls, ["/v1/stt"], "multi-part in-person recording sends one joined file to xAI");
});
