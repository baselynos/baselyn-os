// A busy home never sends a recording to xAI (build 10 review, 2026-12-02, Sol). Whisper's check said busy, its upload
// then answered 409, and that came back as a plain failure, which is what starts the xAI fallback; and a gateway's 504 on
// the voice service's check counted as down, so home was skipped altogether. Now: busy (409, or `busy: true`) is busy on
// the voice and the plain Whisper paths alike, a check's odd answer still tries home, and only a plain connection failure
// is down. Loopback stand-ins only: no real sign-in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    return {"provider": "xai-oauth", "api_key": "fixture-token"}
`);

const room = { id: "home-speaker", label: "Person 1", kind: "room", guess: null, sure: false };
const atHome = { speakers: [room], segments: [{ t0: 0, t1: 1, speaker: room.id, text: "At home.", marked: false }] };
type Reply = { status: number; body?: unknown };
let home: Reply = { status: 200 }, whisper: Reply = { status: 200 };
let health: Record<string, number | "hang" | object> = {};
const calls: string[] = [], held: ServerResponse[] = [];
const stub = createServer(async (req, res) => {
  const answer = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url === "/home/health" || req.url === "/whisper/health") {
    const reply = health[req.url] ?? 404;
    if (reply === "hang") { held.push(res); return; }
    return typeof reply === "number" ? answer(reply, {}) : answer(200, reply);
  }
  if (/^\/v1\/videos\/[0-9a-f-]{36}$/.test(req.url!)) { req.resume(); return answer(404, {}); } // xAI's sign-in check: taken
  calls.push(req.url!);
  if (!await Array.fromAsync(req).then(() => true, () => false)) return;
  if (req.url === "/home/transcribe") return answer(home.status, home.body ?? (home.status === 200 ? atHome : {}));
  if (req.url === "/whisper/transcribe") return answer(whisper.status, whisper.body ?? (whisper.status === 200 ? { text: "From Whisper." } : {}));
  if (req.url === "/v1/stt") return answer(200, { text: "From xAI.", duration: 1, words: [{ text: "From", start: 0, end: 0.4, speaker: 0 }, { text: "xAI.", start: 0.4, end: 1, speaker: 0 }] });
  res.writeHead(404).end();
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
const { BUSY_LIMIT, makeRecordings } = await import("../server/app-line/recordings.ts");
const { CHUNK, makeFiles } = await import("../server/app-line/files.ts");
const { readiness } = await import("../server/app-line/transcript.ts");
const { setXaiWhenHomeDown } = await import("../server/app-line/recording-settings.ts");

const audio = execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=16000",
  "-c:a", "aac", "-f", "adts", "pipe:1"], { timeout: 25_000 });
const phone = "fixture-phone";
let dirs = 0;
const quiet = (t: TestContext) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
};
function record() {
  const dir = join(box.dir, "data", "line-" + ++dirs), events = new EventEmitter();
  const files = makeFiles(() => { throw new Error("No talk attachments in this test"); });
  const store = makeRecordings(dir, files, (event) => events.emit(event.e, event), async () => "sample-home-owner");
  const { recording: id, transfer } = store.begin(phone, { started: "2026-12-02T08:00:00Z",
    format: { codec: "aac-adts", sampleRate: 16000, channels: 1, bitrate: 32_000 } });
  for (let at = 0, seq = 0; at < audio.length; at += CHUNK, seq++) store.chunk(phone, transfer, seq, audio.subarray(at, at + CHUNK));
  store.finish(phone, transfer);
  const file = join(dir, "recordings", id, "recording.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8"));
  store.end(phone, { recording: id, seconds: 1 });
  const until = async (state: string) => {
    while (store.get(phone, id).recording.state !== state) await once(events, "rec.changed");
    return store.get(phone, id);
  };
  const busy = async () => { while (!saved().busySince) await once(events, "rec.changed"); };
  return { id, file, saved, until, busy };
}
const turn = () => new Promise((done) => setImmediate(done));

beforeEach(() => {
  setXaiWhenHomeDown(true); // the switch is on in every test here: busy must keep the audio home anyway
  config.appLine.recordingTranscript = "home";
  config.appLine.transcript = origin + "/home";
  calls.length = 0;
  home = { status: 200 };
  whisper = { status: 200 };
  health = {};
});

test("plain Whisper that says busy on its check and 409 on the upload: the recording waits for it, nothing goes to xAI", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  config.appLine.transcript = ""; // no voice service on this OS: Whisper is home
  for (const busy of [{ status: 409 }, { status: 503, body: { busy: true } }, { status: 200, body: { busy: true } }]) {
    calls.length = 0;
    health["/whisper/health"] = { ok: true, busy: true };
    whisper = busy;
    const run = record();
    await run.busy();
    assert.equal(run.saved().recording.state, "working", JSON.stringify(busy));
    assert.deepEqual(calls, ["/whisper/transcribe"], `${JSON.stringify(busy)}: no audio to xAI`);
    whisper = { status: 200 };
    health["/whisper/health"] = { ok: true };
    t.mock.timers.tick(15_000);
    assert.equal((await run.until("ready")).segments[0].text, "From Whisper.");
    assert.deepEqual(calls, ["/whisper/transcribe", "/whisper/transcribe"]);
    assert.equal(run.saved().transcriptBy, undefined);
  }
});

test("Whisper busy after the voice service failed: still waits, never xAI", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  home = { status: 503 };
  whisper = { status: 409 };
  const run = record();
  await run.busy();
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe"]);
  home = { status: 200 };
  t.mock.timers.tick(15_000);
  assert.deepEqual((await run.until("ready")).segments, atHome.segments);
  assert.equal(calls.includes("/v1/stt"), false);
});

test("a voice service that answers its upload with busy: true is busy, not a failure", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  home = { status: 503, body: { busy: true } };
  const run = record();
  await run.busy();
  assert.equal(run.saved().recording.state, "working");
  assert.deepEqual(calls, ["/home/transcribe"], "Whisper isn't used and xAI isn't asked");
  home = { status: 200 };
  t.mock.timers.tick(15_000);
  assert.deepEqual((await run.until("ready")).segments, atHome.segments);
});

test("home busy past the bound fails with the OS's own tries, and still never goes to xAI", { timeout: 15_000 }, async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
  config.appLine.transcript = "";
  whisper = { status: 409 };
  const run = record();
  await run.busy();
  writeFileSync(run.file, JSON.stringify({ ...run.saved(), busySince: new Date(Date.now() - BUSY_LIMIT - 1000).toISOString() }));
  t.mock.timers.tick(15_000);
  const failed = await run.until("failed");
  assert.ok(failed.recording.retryAt, "a try is planned");
  assert.deepEqual(calls, ["/whisper/transcribe", "/whisper/transcribe"]);

  // The voice service busy for 30 minutes, then Whisper failing outright: that try still stays at home.
  calls.length = 0;
  config.appLine.transcript = origin + "/home";
  home = { status: 409 };
  whisper = { status: 503 };
  const voice = record();
  await voice.busy();
  writeFileSync(voice.file, JSON.stringify({ ...voice.saved(), busySince: new Date(Date.now() - BUSY_LIMIT - 1000).toISOString() }));
  t.mock.timers.tick(15_000);
  await voice.until("failed");
  assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe"]);
});

test("a gateway's 502 or 504 on a check isn't down: home's upload is still tried", { timeout: 15_000 }, async (t) => {
  quiet(t);
  for (const status of [502, 504]) {
    calls.length = 0;
    health = { "/home/health": status, "/whisper/health": status };
    const run = record();
    assert.deepEqual((await run.until("ready")).segments, atHome.segments, String(status));
    assert.deepEqual(calls, ["/home/transcribe"], String(status));

    calls.length = 0;
    home = { status: 503 };
    const plain = record();
    assert.equal((await plain.until("ready")).segments[0].text, "From Whisper.", String(status));
    assert.deepEqual(calls, ["/home/transcribe", "/whisper/transcribe"], `${status}: Whisper had its turn before any xAI`);
    home = { status: 200 };
  }
});

test("the check: down only when no connection can be made, unsure for anything after one", { timeout: 15_000 }, async (t) => {
  const open = new AbortController().signal;
  // A port nothing listens on: refused.
  const closed = createTcp().listen(0, "127.0.0.1");
  await once(closed, "listening");
  const port = (closed.address() as { port: number }).port;
  closed.close();
  assert.equal(await readiness(`http://127.0.0.1:${port}`, open), "down", "refused");
  assert.equal(await readiness(origin + "/home", open), "unsure", "no such check (404)");
  health["/home/health"] = 504;
  assert.equal(await readiness(origin + "/home", open), "unsure", "a gateway's 504");
  health["/home/health"] = { ok: true, busy: true };
  assert.equal(await readiness(origin + "/home", open), "busy");
  health["/home/health"] = 409;
  assert.equal(await readiness(origin + "/home", open), "busy");
  health["/home/health"] = { ok: true };
  assert.equal(await readiness(origin + "/home", open), "up");
  const gone = new AbortController();
  gone.abort();
  assert.equal(await readiness(origin + "/home", gone.signal), "down", "the recording's own deadline for home has passed");

  // Connected, then no answer in time: unsure, the upload goes ahead.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  health["/home/health"] = "hang";
  const slow = readiness(origin + "/home", open);
  while (!held.length) await turn();
  t.mock.timers.tick(5_000);
  assert.equal(await slow, "unsure", "a slow answer");
  for (const res of held.splice(0)) res.destroy();
  t.mock.timers.reset();

  // What the connection itself says (as undici reports it).
  const failing = (code: string, errors?: string[]) => {
    const cause = Object.assign(new Error(code), { code, ...errors && { errors: errors.map((one) => ({ code: one })) } });
    return () => Promise.reject(Object.assign(new TypeError("fetch failed"), { cause }));
  };
  for (const [code, errors, said] of [["UND_ERR_CONNECT_TIMEOUT", undefined, "down"], ["EHOSTUNREACH", undefined, "down"],
    ["ENOTFOUND", undefined, "down"], ["ECONNREFUSED", ["ECONNREFUSED", "ECONNREFUSED"], "down"],
    ["ECONNRESET", undefined, "unsure"], ["UND_ERR_SOCKET", undefined, "unsure"], ["UND_ERR_HEADERS_TIMEOUT", undefined, "unsure"]] as const) {
    const mocked = t.mock.method(globalThis, "fetch", failing(code, errors as string[] | undefined));
    assert.equal(await readiness("http://192.0.2.1/home", open), said, code);
    mocked.mock.restore();
  }
});
