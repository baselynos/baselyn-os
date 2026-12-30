import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { AGENT_KEY, client, configure, sandbox, sandboxEnv, start, stop, useSandbox } from "./helpers.ts";

const box = await sandbox();
const hermes = join(box.dir, "fake-hermes");
const helper = join(import.meta.dirname, "fixtures", "fake-xai-hear.py");
const auth = join(hermes, "hermes_cli", "auth_xai.py");
const python = execFileSync("python3", ["-I", "-B", "-c", "import sys; print(sys.executable)"], { encoding: "utf8", timeout: 5_000 }).trim();
for (const name of ["hermes_cli", "agent", "tools"]) {
  mkdirSync(join(hermes, name), { recursive: true });
  writeFileSync(join(hermes, name, "__init__.py"), "");
}
writeFileSync(auth, `
import os
def resolve_xai_oauth_runtime_credentials(force_refresh=False):
    if os.environ.get("FAKE_XAI_HEAR_SIGNED_OUT"):
        raise RuntimeError("fixture error text should stay private")
    return {"provider": "xai-oauth", "api_key": "fixture-fresh" if force_refresh else "fixture-first"}
`);

const room = { id: "home-speaker", label: "Person 1", kind: "room", guess: null, sure: false };
const atHome = { speakers: [room], segments: [{ t0: 0, t1: 1, speaker: room.id, text: "At home.", marked: false }] };
const word = (text: string, start: number, end: number, speaker = 0) => ({ text, start, end, speaker });
const line = [word("Over", 0, 0.2), word("here.", 0.2, 0.5), word("Second.", 0.5, 1, 1)];
let xaiReply: (upload: { auth?: string }) => { status: number; body: unknown };
let homeStatus = 200;
const held: import("node:http").ServerResponse[] = []; // home requests left open while homeStatus is 0
const calls: string[] = [];
const uploads: { auth?: string; fields: [string, string][]; file: string; bytes: number }[] = [];
// xAI's sign-in check before each upload (a made-up clip id: 404 means the sign-in was taken), kept apart from `calls`.
let checkReply = (_auth?: string) => 404;
const checks: (string | undefined)[] = [];
const stub = createServer(async (req, res) => {
  if (/^\/v1\/videos\/[0-9a-f-]{36}$/.test(req.url!)) {
    req.resume();
    checks.push(req.headers.authorization);
    return res.writeHead(checkReply(req.headers.authorization), { "content-type": "application/json" }).end("{}");
  }
  // The home services' quick readiness checks: these stand-ins have none (404), so the usual upload goes ahead.
  if (req.url === "/home/health" || req.url === "/whisper/health") return res.writeHead(404).end();
  calls.push(req.url!);
  if (req.url === "/home/transcribe") {
    req.resume();
    if (homeStatus === 0) { held.push(res); return; }
    return res.writeHead(homeStatus, { "content-type": "application/json" }).end(JSON.stringify(atHome));
  }
  if (req.url === "/whisper/transcribe") {
    req.resume();
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ text: "From Whisper." }));
  }
  if (req.url !== "/v1/stt") return res.writeHead(404).end();
  const form = await new Request("http://127.0.0.1/v1/stt", {
    method: "POST", headers: { "content-type": req.headers["content-type"]! }, body: new Uint8Array(Buffer.concat(await Array.fromAsync(req))),
  }).formData();
  const file = form.get("file");
  if (!(file instanceof File)) return res.writeHead(400).end();
  const upload = { auth: req.headers.authorization, fields: [...form].map(([name, value]): [string, string] => [name, typeof value === "string" ? value : value.type]),
    file: file.name, bytes: file.size };
  uploads.push(upload);
  const { status, body } = xaiReply(upload);
  if (status === 0) return; // Leave this request open so the helper's socket deadline actually fires.
  if (status === 302) return res.writeHead(302, { location: "/should-not-follow" }).end();
  return res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}).listen(0, "127.0.0.1");
after(() => {
  stub.closeAllConnections();
  stub.close();
  rmSync(box.dir, { recursive: true, force: true });
});
await once(stub, "listening");
const { port } = stub.address() as { port: number };
const origin = `http://127.0.0.1:${port}`;
const fakeEnv = { BWOS_XAI_HEAR_HELPER: helper, FAKE_XAI_HEAR_URL: origin, XAI_API_KEY: "fixture-api-key",
  XAI_BASE_URL: "http://127.0.0.1:9", HERMES_XAI_BASE_URL: "http://127.0.0.1:9", BWOS_TOKEN: "fixture-owner-token" };
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.features = { appLine: true };
  cfg.appLine = { transcript: origin + "/home" };
  cfg.studio.video = { xai: { python, hermes } };
  cfg.content.whisper = { url: origin + "/whisper" };
});
useSandbox(box);
Object.assign(process.env, fakeEnv);
delete process.env.BWOS_WHISPER_URL;
const { config } = await import("../server/config.ts");
const { makeRecordings } = await import("../server/app-line/recordings.ts");
const { CHUNK, makeFiles } = await import("../server/app-line/files.ts");
const { get: signIn } = await import("../server/signin-watch.ts");
const { transcribeAudio } = await import("../server/app-line/whisper.ts");
const recordingDir = join(box.dir, "data", "app-line");

function speech(seconds: number) {
  return execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "flite=text=Over here",
    "-af", `apad=whole_dur=${seconds}`, "-t", String(seconds), "-ar", "16000", "-c:a", "aac", "-f", "adts", "pipe:1"],
  { timeout: 25_000, maxBuffer: 16 * 1024 * 1024 });
}
const audio = speech(1);
const phone = "fixture-phone";
const started = "2026-11-30T12:00:00Z";
const next = "2026-11-30T12:00:01Z";
function recorder() {
  const events = new EventEmitter();
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const store = makeRecordings(recordingDir, files, (event) => events.emit(event.e), async () => "sample-home-owner");
  const changed = () => once(events, "rec.changed");
  return { store, changed };
}

function upload(store: ReturnType<typeof makeRecordings>, transfer: string, data = audio) {
  for (let at = 0, seq = 0; at < data.length; at += CHUNK, seq++) store.chunk(phone, transfer, seq, data.subarray(at, at + CHUNK));
  store.finish(phone, transfer);
}

function record(seconds = 1, setup?: (store: ReturnType<typeof makeRecordings>, id: string) => void, data = audio, legacy = false) {
  const { store, changed } = recorder();
  const { recording: id, transfer } = store.begin(phone, { started, format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  upload(store, transfer, data);
  setup?.(store, id);
  const file = join(recordingDir, "recordings", id, "recording.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  if (legacy) {
    const row = saved();
    delete row.format; // Older uploads had a stored part without a declared wire format.
    writeFileSync(file, JSON.stringify(row));
  }
  store.end(phone, { recording: id, seconds });
  return { id, store, file, saved, changed, finished: () => finished(store, changed, id) };
}

async function finished(store: ReturnType<typeof makeRecordings>, changed: () => Promise<unknown>, id: string) {
  for (;;) {
    const result = store.get(phone, id);
    if (result.recording.state !== "working") {
      assert.equal(result.recording.state, "ready");
      return result;
    }
    await changed();
  }
}

beforeEach(() => {
  config.appLine.recordingTranscript = "xai";
  calls.length = 0;
  uploads.length = 0;
  checks.length = 0;
  checkReply = () => 404;
  homeStatus = 200;
  xaiReply = () => ({ status: 200, body: { text: "Over here. Second.", duration: 1, words: line } });
  delete process.env.FAKE_XAI_HEAR_SIGNED_OUT;
  delete process.env.FAKE_XAI_HEAR_TIMEOUT;
});

const API = "/os/api/app-line";
const setting = API + "/recording-transcript";
test("Phones offers the choice on an OS configured for Grok sign-in and remembers the owner's selection", { timeout: 40_000 }, async () => {
  const web = await sandbox();
  const owner = client(web);
  const viewer = "ab".repeat(32);
  const settings = join(web.dir, "data", "app-line", "recording-settings.json");
  configure(web, (cfg) => {
    cfg.instance = { product: "Sample OS", owner: "Alex" };
    cfg.features = { appLine: true };
  });
  const env = { ...fakeEnv, BWOS_TOKEN: undefined, BWOS_USERS: "fixture:viewer:" + viewer };
  delete env.BWOS_TOKEN;
  let child;
  try {
    child = await start(web, env);
    assert.equal((await owner.get(API + "/devices")).data.recordingTranscript, undefined);
    assert.equal((await owner.post(setting, { source: "xai" })).status, 409);
    await stop(child);
    configure(web, (cfg) => { cfg.studio.video = { xai: { python, hermes } }; });
    child = await start(web, env);
    assert.equal((await owner.get(API + "/devices")).data.recordingTranscript, "home");
    assert.equal((await owner.raw("GET", API + "/devices", undefined, { cookie: "bwos=" + viewer })).status, 403);
    assert.equal((await owner.raw("POST", setting, { source: "xai" }, { cookie: "bwos=" + viewer })).status, 403);
    assert.equal((await owner.raw("POST", setting, { source: "xai" }, { authorization: "Bearer " + AGENT_KEY })).status, 403);
    assert.equal((await owner.post(setting, { source: "other" })).status, 400);
    assert.equal((await owner.post(API + "/recording-summaries", { enabled: true })).status, 200);
    assert.deepEqual((await owner.post(setting, { source: "xai" })).data, { recordingTranscript: "xai" });
    assert.equal(statSync(settings).mode & 0o777, 0o600);
    await stop(child);
    child = await start(web, env);
    const { data } = await owner.get(API + "/devices");
    assert.equal(data.recordingTranscript, "xai");
    assert.equal(data.summarizeRecordings, true);
    assert.deepEqual((await owner.post(setting, { source: "home" })).data, { recordingTranscript: "home" });
    assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), { summaries: true, transcriptSource: "home" });
  } finally {
    if (child) await stop(child);
    rmSync(web.dir, { recursive: true, force: true });
  }
});

test("xAI uploads the audio only and uses redacted timed speaker turns, with no guessed You", { timeout: 12_000 }, async () => {
  xaiReply = () => ({ status: 200, body: { text: "Over here. Secret.", duration: 1,
    words: [word("Over", 0, 0.25), word("here.", 0.25, 0.5), word("sk-test-" + "x".repeat(24), 0.5, 1, 1)] } });
  const run = record(1, (store, recording) => {
    store.mark(phone, { recording, at: 0.5 });
    store.mark(phone, { recording, at: 1 });
  });
  const result = await run.finished();
  assert.deepEqual(calls, ["/v1/stt"]);
  assert.deepEqual(uploads, [{ auth: "Bearer fixture-first", fields: [["model", "grok-voice-transcribe-2.0"], ["diarize", "true"], ["file", "audio/aac"]],
    file: "recording.aac", bytes: audio.length }]);
  assert.deepEqual(result.recording.speakers.map(({ label, kind, sure, guess }) => ({ label, kind, sure, guess })), [
    { label: "Person 1", kind: "room", sure: false, guess: null }, { label: "Person 2", kind: "room", sure: false, guess: null },
  ]);
  const [first, second] = result.recording.speakers;
  assert.deepEqual(result.segments, [
    { t0: 0, t1: 0.5, speaker: first.id, text: "Over here.", marked: false },
    { t0: 0.5, t1: 1, speaker: second.id, text: "[redacted]", marked: true },
  ]);
  assert.equal(run.saved().transcriptFallback, undefined);
  assert.ok(signIn("xai-oauth").lastOkAt);
});

test("xAI receives the identified container for every legacy recording format", { timeout: 15_000 }, async () => {
  const formats = [
    ["wav", "wav"], ["mp4", "m4a", "-c:a", "aac", "-movflags", "+frag_keyframe+empty_moov"],
    ["matroska", "mkv", "-c:a", "flac"], ["ogg", "ogg"], ["flac", "flac"], ["mp3", "mp3"],
  ];
  for (const [muxer, suffix, ...options] of formats) {
    const converted = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "aac", "-i", "pipe:0", ...options, "-f", muxer, "pipe:1"],
      { input: audio, timeout: 3_000 });
    const result = await record(1, undefined, converted, true).finished();
    const sent = uploads.at(-1);
    assert.equal(sent?.file, "recording." + suffix);
    assert.equal(sent.bytes, converted.length);
    assert.equal(result.segments[0].text, "Over here.");
  }
  assert.deepEqual(calls, Array(formats.length).fill("/v1/stt"));
});

test("parts keep separate room voices and put overlapping call sides on the same recording timeline", { timeout: 12_000 }, async () => {
  xaiReply = () => ({ status: 200, body: { text: "Part.", duration: 1, words: [word("Part.", 0.25, 0.75)] } });
  const { recording, segments } = await record(4, (store, recording) => {
    const add = (kind: "in-person" | "computer-call" | "phone-call", offset: number, started: string, side?: "you" | "them") =>
      upload(store, store.part(phone, { recording, kind, offset, started, side }).transfer);
    add("in-person", 1, next);
    add("computer-call", 2, "2026-11-30T12:00:02Z", "you");
    add("computer-call", 2, "2026-11-30T12:00:02Z", "them");
    add("phone-call", 3, "2026-11-30T12:00:03Z");
    store.mark(phone, { recording, at: 2.25 });
  }).finished();
  const names = new Map(recording.speakers.map(({ id, label, kind }) => [id, [label, kind]]));
  assert.deepEqual(segments.map(({ t0, t1, speaker, marked }) => [t0, t1, ...names.get(speaker)!, marked]), [
    [0.25, 0.75, "Person 2", "room", false],
    [1.25, 1.75, "Person 3", "room", false],
    [2.25, 2.75, "You", "you", true],
    [2.25, 2.75, "On the phone", "phone", true],
    [3.25, 3.75, "On the phone 2", "phone", false],
  ]);
  assert.deepEqual(calls, Array(5).fill("/v1/stt"));
});

test("Home and an OS without the xAI sign-in keep the original home result and never upload", { timeout: 12_000 }, async () => {
  assert.notDeepEqual((await record().finished()).segments, atHome.segments);
  calls.length = 0;
  config.appLine.recordingTranscript = "home";
  assert.deepEqual((await record().finished()).segments, atHome.segments);
  config.appLine.recordingTranscript = "xai";
  const oauth = config.studio.video!.xai;
  try {
    delete config.studio.video!.xai;
    assert.deepEqual((await record().finished()).segments, atHome.segments);
  } finally { config.studio.video!.xai = oauth; }
  assert.deepEqual(calls, ["/home/transcribe", "/home/transcribe"]);
});

test("xAI's sign-in is checked before the audio goes, refreshed once when it isn't taken, and the audio goes up once", { timeout: 12_000 }, async () => {
  checkReply = (auth) => auth === "Bearer fixture-first" ? 401 : 404;
  await record().finished();
  assert.deepEqual(checks, ["Bearer fixture-first", "Bearer fixture-fresh"]);
  assert.deepEqual(calls, ["/v1/stt"]);
  assert.deepEqual(uploads.map(({ auth, bytes }) => [auth, bytes]), [["Bearer fixture-fresh", audio.length]]);
  assert.equal(signIn("xai-oauth").lastError, null);
});

for (const status of [401, 403, 413, 500, 302, 0, 200]) test(`xAI ${status === 200 ? "without speaker timings" : status === 0 ? "that times out" : "HTTP " + status} falls back privately through home to Whisper`, { timeout: 12_000 }, async () => {
  homeStatus = 503;
  xaiReply = () => ({ status, body: { text: "Untimed words.", duration: 1, words: [] } });
  if (status === 0) process.env.FAKE_XAI_HEAR_TIMEOUT = "1";
  const run = record();
  const result = await run.finished();
  // A 401 on the upload itself is the end of xAI for this try: the audio never goes up twice.
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe", "/whisper/transcribe"]);
  assert.equal(run.saved().transcriptFallback, true);
  assert.equal(result.segments[0].text, "From Whisper.");
  assert.equal("transcriptFallback" in result, false);
  if (status === 401) assert.match(signIn("xai-oauth").lastError?.message ?? "", /sign in again/i);
});

test("a missing xAI sign-in goes to the home service and updates Sign-ins without copying the original error", { timeout: 12_000 }, async () => {
  process.env.FAKE_XAI_HEAR_SIGNED_OUT = "1";
  const run = record();
  assert.deepEqual((await run.finished()).segments, atHome.segments);
  assert.deepEqual(calls, ["/home/transcribe"]);
  assert.equal(run.saved().transcriptFallback, true);
  assert.match(signIn("xai-oauth").lastError?.message ?? "", /sign in again/i);
  assert.doesNotMatch(signIn("xai-oauth").lastError?.message ?? "", /fixture/);
});

test("a busy home service after xAI fails retries at home even across a restart", { timeout: 12_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  xaiReply = () => ({ status: 503, body: {} });
  homeStatus = 409;
  const run = record();
  await run.changed();
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe"]);
  assert.equal(run.saved().recording.state, "working");
  homeStatus = 200;
  const resumed = recorder();
  resumed.store.resume();
  assert.deepEqual((await finished(resumed.store, resumed.changed, run.id)).segments, atHome.segments);
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe", "/home/transcribe"]);
  assert.equal(run.saved().transcriptFallback, true);
});

test("a restart while home is still working after xAI fails does not send the recording to xAI again", { timeout: 20_000 }, async () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  xaiReply = () => ({ status: 503, body: {} });
  homeStatus = 0; // home takes its time: the request stays open
  const run = record();
  while (!calls.includes("/home/transcribe")) await wait(20);
  assert.equal(run.saved().recording.state, "working");
  assert.equal(run.saved().xaiFallbackPending, true);
  homeStatus = 200;
  const resumed = recorder();
  resumed.store.resume();
  assert.deepEqual((await finished(resumed.store, resumed.changed, run.id)).segments, atHome.segments);
  assert.deepEqual(calls, ["/v1/stt", "/home/transcribe", "/home/transcribe"]);
  // Let the first run's open request go and wait for that run to end, so it cannot reach into the next test.
  for (const res of held.splice(0)) res.destroy();
  while (!calls.includes("/whisper/transcribe")) await wait(20);
  await wait(200);
});

test("after xAI transcribes, a hand-renamed speaker survives the existing rerun and finish paths", { timeout: 12_000 }, async () => {
  const run = record();
  const { recording } = await run.finished();
  assert.equal(recording.speakers.length, 2);
  run.store.name(phone, { recording: run.id, speaker: recording.speakers[0].id, name: "Sample guest" });
  const before = run.saved();
  before.recording.state = "working";
  writeFileSync(run.file, JSON.stringify(before));
  run.store.end(phone, { recording: run.id, seconds: 1 });
  const resumed = recorder();
  resumed.store.resume();
  assert.equal(run.saved().recording.state, "ready");
  assert.deepEqual(run.saved().segments, before.segments);
  assert.equal(run.saved().recording.speakers[0].label, "Sample guest");
  assert.equal(run.saved().editedVersion, before.editedVersion);
  assert.deepEqual(calls, ["/v1/stt"]);
});

// The two tests below are about parts sent to xAI one by one. Since 41ecd925 (2026-12-03) parts that are all in-person
// are joined into one file and sent once (app-line-recording-retry.test.ts checks that), so their second part is a
// phone call, which is never joined. Until 2026-12-05 they used an in-person part and passed only where ffmpeg couldn't
// join (no flite on the Mac, so not run there at all); on Mira the join worked and only one part was sent.
test("xAI accepts a silent part beside spoken parts", { timeout: 12_000 }, async () => {
  const good = xaiReply;
  xaiReply = (upload) => uploads.length === 1 ? { status: 200, body: { text: "", duration: 1, words: [] } } : good(upload);
  const run = record(2, (store, recording) => upload(store, store.part(phone, { recording, kind: "phone-call", offset: 1, started: next }).transfer));
  assert.equal((await run.finished()).segments[0].t0, 1);
  assert.deepEqual(calls, ["/v1/stt", "/v1/stt"]);
});

test("a refused later part discards the partial xAI result and keeps the home transcript", { timeout: 12_000 }, async () => {
  const good = xaiReply;
  xaiReply = (upload) => uploads.length === 2 ? { status: 413, body: {} } : good(upload);
  const run = record(2, (store, recording) => upload(store, store.part(phone, { recording, kind: "phone-call", offset: 1, started: next }).transfer));
  assert.deepEqual((await run.finished()).segments, atHome.segments);
  assert.deepEqual(calls, ["/v1/stt", "/v1/stt", "/home/transcribe"]);
  assert.equal(run.saved().transcriptFallback, true);
});

test("a recording over an hour keeps one xAI diarization pass and the words near its end", { timeout: 45_000 }, async () => {
  const seconds = 3602, long = speech(seconds);
  xaiReply = () => ({ status: 200, body: { text: "End.", duration: seconds, words: [word("End.", 3601, 3601.5)] } });
  const { segments } = await record(seconds, undefined, long).finished();
  assert.deepEqual(calls, ["/v1/stt"]);
  assert.equal(uploads[0].bytes, long.length);
  assert.equal(segments[0].t0, 3601);
});

test("files over the xAI limit are refused before upload", () => {
  const large = join(box.dir, "too-large.wav");
  writeFileSync(large, "");
  truncateSync(large, 500_000_001);
  try {
    const result = spawnSync("python3", ["-I", "-B", helper, hermes], {
      env: { ...sandboxEnv(box), FAKE_XAI_HEAR_URL: origin }, input: JSON.stringify({ file: large, format: "wav" }), encoding: "utf8", timeout: 5_000,
    });
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /size/);
    assert.deepEqual(calls, []);
  } finally { rmSync(large); }
});

test("switching recordings to xAI leaves phone dictation and Talk it out on plain Whisper", { timeout: 12_000 }, async () => {
  assert.equal((await record().finished()).segments[0].text, "Over here.");
  const file = join(box.dir, "dictation.aac");
  writeFileSync(file, audio);
  assert.equal((await transcribeAudio(file, 5_000)).text, "From Whisper.");
  const { whisper } = await import("../server/talk.ts");
  assert.equal((await whisper(file, 5_000)).text, "From Whisper.");
  assert.deepEqual(calls, ["/v1/stt", "/whisper/transcribe", "/whisper/transcribe"]);
});
