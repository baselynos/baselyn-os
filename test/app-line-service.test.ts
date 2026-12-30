import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection, createServer as createSocket } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { WebSocket } from "ws";
import { connectLocal } from "../server/app-line/local.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop } from "./helpers.ts";

const fixture = process.env.BWOS_TEST_LINE_SOURCE;
const browser = process.env.BWOS_TEST_LINE_BROWSER === "1";
const browserPairing = process.env.BWOS_TEST_LINE_PAIRING;
const large = process.env.BWOS_TEST_LINE_LARGE === "1";
const recordingNotes = process.env.BWOS_TEST_LINE_NOTES === "1";
const API = "/os/api/app-line";
const boot = { protocol: 0, platform: "ios", app: "Fixture" };
const bridgeKey = "33".repeat(32); // The line checkout's Hermes test peer uses this fixture value.
const adminKey = "44".repeat(32), socketKey = "55".repeat(32);

async function until<T>(check: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(30);
  }
  throw new Error("Timed out waiting for test fixture");
}

test("the sealed phone line uses the OS and keeps its talk open during an OS restart", { skip: !fixture || (process.platform !== "linux" && "the hand-off it files and exports through is Linux-only (handoff.ts)"), timeout: large ? 900_000 : 180_000 }, async (t) => {
  const base = fixture!;
  const { CHUNK_SIZE, LineClient, softwareIdentity } = await import(pathToFileURL(join(base, "packages/line-protocol/src/index.ts")).href);
  const box = await sandbox();
  const owner = client(box);
  const state = join(box.dir, "line"), home = join(box.dir, "home"), spool = join(state, "hand-off");
  const osSocket = join(state, "sockets", "os.sock"), adminSocket = join(state, "sockets", "admin.sock"), bridgeSocket = join(state, "sockets", "bridge.sock");
  const resource = API + "/local";
  mkdirSync(home, { mode: 0o700 });
  mkdirSync(spool, { recursive: true, mode: 0o700 });
  const zipped = Buffer.alloc(170_005);
  for (let i = 0; i < zipped.length; i++) zipped[i] = i % 251;
  writeFileSync(join(box.library, "Owner manual.zip"), zipped);
  const archive = join(box.dir, "data", "rooms", ".archive");
  mkdirSync(archive, { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(join(archive, "fixture-room.json"), JSON.stringify({ id: "fixture-room", name: "Site archive", lead: "helper", members: ["helper"],
    createdAt: now, updatedAt: now, messages: [{ id: "native-room-message", from: "helper", kind: "message", at: now, text: "Archived cobalt blueprints." }] }));
  const source = join(spool, "received-upload");
  writeFileSync(source, "large synthetic upload\n", { mode: 0o600 }); // as the line writes its received files
  truncateSync(source, (35 << 20) + 7);
  const outside = join(box.dir, "outside");
  writeFileSync(outside, "does not belong to the line");
  symlinkSync(outside, join(spool, "outside-link"));
  const projects = join(box.dir, "projects");
  mkdirSync(join(projects, "Test Site"), { recursive: true });

  const ports = [createSocket()];
  for (const sock of ports) await new Promise<void>((ok) => sock.listen(0, "127.0.0.1", ok));
  const [direct] = ports.map((sock) => (sock.address() as { port: number }).port);
  for (const sock of ports) await new Promise<void>((ok) => sock.close(() => ok()));

  let arrived = false, aborted = false, transcriptions = 0, transcription: any;
  const voice = createServer(async (req, res) => {
    if (req.url === "/voice/transcribe") {
      transcriptions++;
      const form = await new Response(Buffer.concat(await Array.fromAsync(req)), { headers: { "content-type": req.headers["content-type"]! } }).formData();
      transcription = JSON.parse(String(form.get("manifest")));
      return res.end(JSON.stringify({ speakers: [{ id: "sample-voice", label: "You", kind: "you", guess: null, sure: true }],
        segments: [{ t0: 0, t1: 1, speaker: "sample-voice", text: "Synthetic recording", marked: false }] }));
    }
    if (req.url === "/p/helper/v1/chat/completions") {
      const body = Buffer.concat(await Array.fromAsync(req)).toString();
      const content = body.includes("Suggest one short") ? "Use the cobalt sample." : '{"summary":"Sample recording summary.","todos":[]}';
      return res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    }
    if (req.url === "/v1/capabilities") return res.end("{}");
    if (req.url !== "/transcribe") return res.writeHead(404).end();
    await Array.fromAsync(req);
    arrived = true;
    res.on("close", () => { aborted = !res.writableEnded; });
  }).listen(0, "127.0.0.1");
  await once(voice, "listening");
  const voiceUrl = `http://127.0.0.1:${(voice.address() as { port: number }).port}`;
  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Sample Owner" };
    c.features = { appLine: true };
    c.appLine = { adminSocket, osSocket, uploadSpool: spool, transcript: voiceUrl + "/voice" };
    c.hermes = { api: voiceUrl, profiles: [{ id: "helper", name: "Sample Agent" }, { id: "reviewer", name: "Sample Reviewer" }] };
    c.projects = { roots: [{ path: projects, kind: "mine" }] };
    c.studio = {};
  });
  const env = { HOME: home, PATH: "/usr/bin:/bin", BWOS_CODEX_BIN: undefined, BWOS_CLAUDE_BIN: undefined,
    BWOS_HERMES_HOME: join(home, "hermes"), BWOS_WHISPER_URL: voiceUrl, BWAPP_ADMIN_KEY: adminKey,
    BWOS_APP_LINE_LOCAL_KEY: socketKey, BWOS_APP_LINE_DEV: "0", BWOS_AGENT_KEYS: `helper:${AGENT_KEY}`,
    HERMES_KEY_HELPER: "fixture-helper-key", ...(browser ? { BWOS_DIST: resolve(process.env.BWOS_TEST_LINE_BROWSER_DIST ?? "dist") } : {}) };
  const children: ChildProcess[] = [];
  let os: ChildProcess;
  const phone = new LineClient({ identity: softwareIdentity(randomBytes(32)), random: randomBytes, timeoutMs: 30_000 });
  const request = phone.request.bind(phone);
  phone.request = async (method: string, payload: unknown) => {
    try { return await request(method, payload); }
    catch (error) { throw new Error(`Phone request ${method} failed: ${error}`, { cause: error }); }
  };
  let ws: WebSocket | undefined;
  t.after(async () => {
    ws?.terminate(); phone.close(); voice.closeAllConnections(); voice.close();
    await Promise.all(children.map(stop));
    rmSync(box.dir, { recursive: true, force: true });
  });
  async function startOs() { os = await start(box, env); children.push(os); }
  await startOs();

  const down = (await owner.get(API + "/devices")).data;
  assert.deepEqual(down, { devices: [], waiting: [], mode: "line", connected: false, summarizeRecordings: false, suggestReplies: false, recordingHelper: null });
  assert.equal((await owner.post(API + "/pair")).status, 503);

  const raw = async (headers = {}) => {
    const socket = new WebSocket("ws://localhost" + resource, { headers, createConnection: () => createConnection(osSocket), handshakeTimeout: 1500 });
    await once(socket, "open");
    return socket;
  };
  assert.equal(statSync(join(state, "sockets")).mode & 0o777, 0o700);
  assert.equal(statSync(osSocket).mode & 0o777, 0o600);
  await assert.rejects(once(new WebSocket(`ws://127.0.0.1:${box.port}${resource}`), "open"));
  await assert.rejects(raw({ origin: "http://example.test" }));
  await assert.rejects(raw({ "x-forwarded-for": "127.0.0.1" }));
  const unauthenticated = await raw();
  const denied = once(unauthenticated, "close");
  unauthenticated.send(JSON.stringify({ id: "too-soon", device: "other", req: { t: "req", id: "too-soon", m: "boot", p: boot } }));
  await denied;
  const connect = (key: string) => connectLocal(osSocket, resource, "os", key);
  await assert.rejects(connect(adminKey));
  await sleep(50);
  let directSocket = ws = await connect(socketKey);
  const device = "fixture-device-issued-by-line";
  let seq = 0;
  async function send(frame: object) {
    const answer = once(directSocket, "message");
    directSocket.send(JSON.stringify({ id: String(++seq), device, ...frame }));
    return JSON.parse(String((await answer)[0]));
  }
  assert.equal((await send({ req: { t: "req", id: "boot", m: "boot", p: boot } })).res.ok, true);
  await assert.rejects(connect(socketKey));
  assert.equal((await send({ req: { t: "req", id: "talk", m: "talks.list", p: {} } })).res.error.kind, "off");
  const upload = { source, name: "Drawings.zip", agent: "helper" };
  const saved = await send({ fileUpload: upload });
  assert.equal(saved.libraryPath, "Inbox/Sample Agent/From Sample Owner/Drawings.zip");
  assert.equal(statSync(saved.path).size, (35 << 20) + 7);
  const another = await send({ fileUpload: upload });
  assert.equal(another.libraryPath, "Inbox/Sample Agent/From Sample Owner/Drawings-1.zip");
  const project = await send({ fileUpload: { ...upload, project: "test-site" } });
  assert.equal(project.libraryPath, "~test-site/Drawings.zip");
  const keyed = { ...upload, key: "fixture-filing-once" };
  const filed = await send({ fileUpload: keyed });
  assert.equal((await send({ fileUpload: keyed })).path, filed.path);
  const receiptPath = join(box.dir, "data", "app-line", "file-receipts", createHash("sha256").update(keyed.key).digest("hex") + ".json");
  const receiptState = JSON.parse(readFileSync(receiptPath, "utf8")), fileStat = statSync(filed.path, { bigint: true });
  delete receiptState.filed;
  receiptState.pending = { path: filed.path, dev: fileStat.dev.toString(), ino: fileStat.ino.toString() };
  writeFileSync(receiptPath, JSON.stringify(receiptState));
  const priorClosed = once(directSocket, "close"); directSocket.close(); await priorClosed;
  await stop(os!); await startOs();
  directSocket = ws = await connect(socketKey);
  assert.equal((await send({ req: { t: "req", id: "boot-again", m: "boot", p: boot } })).res.r.libraryUploadKeyed, true);
  assert.equal((await send({ fileUpload: keyed })).path, filed.path);
  assert.equal((await send({ device: "other", req: { t: "req", id: "boot-other", m: "boot", p: boot } })).res.ok, true);
  const foreign = await send({ device: "other", fileUpload: { ...upload, device } });
  assert.equal(foreign.device, "other");
  assert.equal(foreign.error.kind, "not-found");
  assert.equal((await send({ fileUpload: { ...upload, source: join(spool, "outside-link") } })).error.kind, "not-found");
  renameSync(box.library, box.library + ".offline");
  assert.match((await send({ fileUpload: upload })).error.say, /Library isn't available/);
  assert.equal(statSync(source).size, (35 << 20) + 7);
  renameSync(box.library + ".offline", box.library);

  const sample = Buffer.from("RIFF\0\0\0\0WAVEfmt ");
  const audio = (await send({ req: { t: "req", id: "voice", m: "upload.begin", p: { for: "hear", name: "voice.wav", size: sample.length } } })).res.r.transfer;
  assert.equal((await send({ chunk: { transfer: audio, seq: 0, data: sample.toString("base64") } })).next, 1);
  assert.equal((await send({ finish: audio })).done, true);
  directSocket.send(JSON.stringify({ id: "slow-hear", device, req: { t: "req", id: "slow-hear", m: "hear", p: { transfer: audio } } }));
  await until(() => arrived);
  const clipFolder = (id: string) => join(box.dir, "data", "app-line", "uploads", id);
  assert.ok(existsSync(clipFolder(audio)));
  directSocket.send(JSON.stringify({ t: "cancel", id: "slow-hear" }));
  await until(() => aborted);
  await until(() => !existsSync(clipFolder(audio)));
  assert.equal((await send({ req: { t: "req", id: "after-cancel", m: "jot.list", p: {} } })).res.ok, true);
  const closed = once(directSocket, "close"); directSocket.close(); await closed;
  await until(() => aborted);
  arrived = false;
  aborted = false;

  const configPath = join(state, "config.json"), envPath = join(state, "env");
  writeFileSync(configPath, JSON.stringify({ id: "fixture-line", name: "Sample OS", owner: "Sample Owner", database: join(state, "line.sqlite"), handoff: spool,
    bridgeSocket, direct: { host: "127.0.0.1", port: direct, route: "home" },
    osSocket, adminSocket, routes: [`http://127.0.0.1:${direct}`], profiles: [{ id: "helper", name: "Sample Agent", bridgeKeyEnv: "TEST_BRIDGE" }] }), { mode: 0o600 });
  writeFileSync(envPath, `BWAPP_ADMIN_KEY=${adminKey}\nBWOS_APP_LINE_LOCAL_KEY=${socketKey}\nBWAPP_NOISE_PRIVATE=${"22".repeat(32)}\nTEST_BRIDGE=${bridgeKey}\n`, { mode: 0o600 });
  let logs = "";
  const run = (file: string, args: string[], vars: Record<string, string>) => {
    const child = spawn(process.execPath, ["--import", join(base, "home/node_modules/tsx/dist/loader.mjs"), join(base, file), ...args],
      { cwd: join(base, "home"), env: { HOME: home, PATH: process.env.PATH, ...vars }, stdio: ["ignore", "pipe", "pipe"] });
    child.stderr.on("data", (chunk) => { logs += chunk; });
    child.stdout.on("data", (chunk) => { logs += chunk; });
    children.push(child);
  };
  run("home/src/main.ts", [], { BWAPP_CONFIG_PATH: configPath, BWAPP_ENV_PATH: envPath });
  await until(async () => (await owner.get(API + "/devices")).data.connected).catch((error) => { throw new Error(logs, { cause: error }); });
  run("home/test/peer.ts", ["hermes"], { BWAPP_FIXTURE: JSON.stringify({ dir: state, bridgeSocket, direct, os: osSocket, adminPath: adminSocket, profile: "helper" }) });

  if (browser) console.log(`Settings fixture port ${box.port}`);
  if (browserPairing) await until(() => existsSync(browserPairing), 60_000);
  const pair = browserPairing ? JSON.parse(readFileSync(browserPairing, "utf8")) : (await owner.post(API + "/pair")).data;
  let compared: string | undefined;
  const pending = phone.pair(pair.pairing, "Test line phone", "ios", (check: string) => { compared = check; });
  void pending.catch(() => {});
  const waiting = await until(async () => compared && (await owner.get(API + "/devices")).data.waiting[0]);
  assert.equal(waiting.check, compared);
  assert.deepEqual((await owner.get(API + "/devices")).data.devices, []);
  if (browser) {
    await until(async () => (await owner.get(API + "/devices")).data.devices.find((d: { id: string }) => d.id === waiting.id), 85_000);
  } else {
    assert.equal((await owner.post(API + "/waiting/" + waiting.id, { action: "approve", check: waiting.check })).status, 200);
  }
  const info = await pending;
  await phone.connect(info, boot);
  assert.equal((await phone.request("boot", boot)).has.includes("suggest"), false);
  assert.ok(Array.isArray((await phone.request("today.get", {})).needs));
  assert.equal((await phone.request("jot.add", { text: "Bring the sample.", kind: "note" })).item.text, "Bring the sample.");
  assert.equal((await phone.request("jot.list", {})).items[0].text, "Bring the sample.");
  const files = (await phone.request("search", { q: "Owner manual", in: ["file"] })).hits;
  const download = (await phone.request("files.open", { ref: files[0].file.ref })).view;
  assert.equal(download.as, "download");
  assert.deepEqual(Buffer.from(await phone.download(download.transfer)), zipped);

  const hit = await until(async () => (await phone.request("search", { q: "cobalt blueprints", in: ["talk"] })).hits[0]);
  assert.equal(hit.talk.id, "os:room:fixture-room");
  const hitRoom = await phone.request("talks.open", { talk: hit.talk.id, at: hit.message });
  assert.equal(hitRoom.messages.find((m: { id: string }) => m.id === hit.message).text, "Archived cobalt blueprints.");
  assert.deepEqual((await phone.request("talks.files", { talk: hit.talk.id })).files, []);
  const osAreas = (await phone.request("os.areas", {})).areas;
  assert.equal(osAreas.find((area: { id: string }) => area.id === "rooms").fact, "1 room");

  const ask = await owner.raw("POST", "/os/api/agent/asks", { title: "Which paint sample?", kind: "question", task: "TASK-1234" }, { authorization: "Bearer " + AGENT_KEY });
  assert.equal(ask.status, 200);
  const need = (await phone.request("today.get", {})).needs.find((n: { id: string }) => n.id === "ask:" + ask.data.id);
  assert.ok(need);
  await phone.request("needs.answer", { id: need.id, answer: { say: "Use the cobalt sample." } });
  await phone.request("needs.answer", { id: need.id, answer: { say: "Use the cobalt sample." } });
  const sent = (await phone.request("talks.list", {})).talks.filter((item: { id: string; lastLine: string }) => item.id.startsWith("os-talk:") && item.lastLine.includes("Which paint sample"));
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /^Which paint sample\?/);
  const answerTalk = await phone.request("talks.open", { talk: sent[0].id });
  const answer = answerTalk.messages.find((m: { text: string }) => m.text.includes("Use the cobalt sample."));
  assert.match(answer.text, /Sample Owner answered: Use the cobalt sample\./);
  assert.doesNotMatch([sent[0].title, sent[0].lastLine, answer.text].join("\n"), /ASK-[0-9A-F]{8}|TASK-1234|in the OS|His answer/);

  const go = await owner.raw("POST", "/os/api/agent/asks", { title: "Print the order slips", kind: "go", detail: "Print one copy for the shop." },
    { authorization: "Bearer " + AGENT_KEY });
  const needGo = (await phone.request("today.get", { v: 2 })).needs.find((n: { id: string }) => n.id === "ask:" + go.data.id);
  assert.ok(needGo.here);
  assert.deepEqual(await phone.request("needs.answer", { id: needGo.id, answer: "yes" }), {});
  const goTalk = (await phone.request("talks.list", {})).talks.find((item: { title: string }) => item.title.startsWith("Print the order slips"));
  assert.ok(goTalk);
  const goAnswer = (await phone.request("talks.open", { talk: goTalk.id })).messages.find((m: { text: string }) => m.text.includes("answered: Go"));
  assert.match(goAnswer.text, /Print one copy for the shop\./);
  assert.doesNotMatch(goAnswer.text, /ASK-[0-9A-F]{8}/);
  const own = { agent: "helper", key: "today-owner-file", text: "Please check this manual.", files: [files[0].file.ref] };
  const receipt = await owner.post(API + "/agent/say", own);
  assert.equal(receipt.status, 200, JSON.stringify(receipt.data));
  assert.deepEqual((await owner.post(API + "/agent/say", own)).data, receipt.data);
  const opened = await phone.request("talks.open", { talk: receipt.data.talk, at: receipt.data.message });
  const ourMessage = opened.messages.find((m: { id: string }) => m.id === receipt.data.message);
  assert.equal(ourMessage.files[0].name, "Owner manual.zip");
  // The fixture's bridge saves a line journal only. Suggestions need a conversation
  // the OS itself can read, such as the room opened above. The phone never supplies its history.
  assert.equal((await phone.request("suggest", { talk: hit.talk.id })).text, null);
  assert.equal((await owner.post(API + "/suggested-replies", { enabled: true })).data.suggestReplies, true);
  assert.equal((await phone.request("suggest", { talk: receipt.data.talk })).text, null);
  assert.equal((await phone.request("suggest", { talk: hit.talk.id })).text, "Use the cobalt sample.");

  const format = { codec: "aac-adts", sampleRate: 44100, channels: 1, bitrate: 64000 };
  const audioPart = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", "-f", "adts", "pipe:1"]);
  const recStart = { started: now, device: info.deviceId, key: "two-parts", format };
  const rec = await phone.request("rec.begin", recStart);
  assert.deepEqual(await phone.request("rec.begin", recStart), rec);
  await phone.upload(rec.transfer, audioPart);
  const part = await phone.request("rec.part", { recording: rec.recording, kind: "phone-call", started: new Date(Date.parse(now) + 3000).toISOString(),
    offset: 1, gap: { from: 1, to: 3, why: "paused" } });
  await phone.upload(part.transfer, audioPart);
  await phone.request("rec.end", { recording: rec.recording, seconds: 2 });
  await until(async () => (await phone.request("rec.get", { recording: rec.recording })).recording.state === "ready");
  assert.deepEqual(transcription.parts, [{ kind: "in-person", start: 0 }, { kind: "phone-call", start: 1 }]);
  await phone.request("rec.name", { recording: rec.recording, speaker: "sample-voice", name: "Owner edited name" });
  await phone.request("rec.send", { recording: rec.recording, to: "agent" });
  const recordingPath = join(box.dir, "data", "app-line", "recordings", rec.recording, "recording.json");
  const edited = JSON.parse(readFileSync(recordingPath, "utf8"));
  assert.equal(edited.editedVersion, edited.transcriptVersion);
  assert.deepEqual(edited.parts[1].gap, { from: 1, to: 3, why: "paused" });

  if (recordingNotes) {
    const saved = { recording: rec.recording };
    await phone.request("rec.thoughts", { ...saved, text: "Keep the blue sample." });
    assert.equal((await phone.request("rec.get", saved)).recording.thoughts, "Keep the blue sample.");
    await owner.post(API + "/recording-summaries", { enabled: true });
    await phone.request("rec.rewrite", saved);
    await until(async () => (await phone.request("rec.get", saved)).recording.summary);
    const { talk: discussion } = await phone.request("rec.discuss", saved);
    const thread = await phone.request("talks.open", { talk: discussion.id });
    const handoff = thread.messages.find((m: { from: string }) => m.from === "you");
    assert.match(handoff.text, /^I'd like to discuss the recording/);
    assert.equal(handoff.files[0].fileName, "Recording notes and transcript.md");
    const view = (await phone.request("files.open", { ref: handoff.files[0].ref })).view;
    const transcript = view.as === "markdown" ? view.text : Buffer.from(await phone.download(view.transfer)).toString();
    assert.match(transcript, /Sample recording summary\./);
    assert.match(transcript, /Keep the blue sample\./);
    assert.match(transcript, /0:00 Owner edited name: Synthetic recording/);
  }

  if (large) {
    const size = 2 ** 30, block = Buffer.alloc(CHUNK_SIZE), original = createHash("sha256");
    const { transfer } = await phone.request("upload.begin", { for: "talk", name: "Fixture 1GiB.zip", mime: "application/zip", size });
    async function* bytes(from: number, to: number) {
      for (let offset = from; offset < to; offset += block.length) {
        const piece = block.fill((offset / block.length) % 251).subarray(0, Math.min(to - offset, block.length));
        original.update(piece);
        yield piece;
      }
    }
    const middle = CHUNK_SIZE * 8192;
    const next = await phone.upload(transfer, bytes(0, middle), { final: false });
    await phone.upload(transfer, bytes(middle, size), { startSequence: next });
    const { talk } = await phone.request("talks.new", { agent: "helper" });
    const message = await phone.request("talks.say", { talk: talk.id, text: "Synthetic large upload", key: "large-zip", files: [transfer] });
    const item = (await phone.request("talks.open", { talk: talk.id, at: message.message })).messages.find((m: { id: string }) => m.id === message.message);
    assert.equal(item.files[0].size, size);
    const path = join(box.library, "Inbox", "Sample Agent", "From Sample Owner", "Fixture 1GiB.zip");
    await until(() => { try { return statSync(path).size === size; } catch { return false; } }, 90_000);
    const file = await until(async () => (await phone.request("search", { q: "Fixture 1GiB", in: ["file"] })).hits[0]?.file);
    const view = (await phone.request("files.open", { ref: file.ref })).view;
    assert.equal(view.as, "download");
    const actual = createHash("sha256");
    let received = 0;
    await phone.download(view.transfer, { write(data: Uint8Array) { actual.update(data); received += data.length; } });
    assert.equal(received, size);
    assert.equal(actual.digest("hex"), original.digest("hex"));
    t.diagnostic("Streamed 1 GiB through the sealed line into the OS Library, then downloaded it from the OS with matching SHA-256.");
  }

  const talk = (await phone.request("talks.new", { agent: "helper" })).talk.id;
  let writing = false, completed = false, osUp = true;
  phone.on("talk.writing", (e: { talk: string }) => { if (e.talk === talk) writing = true; });
  phone.on("talk.done", (e: { talk: string; message: { text: string } }) => {
    if (e.talk === talk) completed = e.message.text.includes("Bring a tape measure");
  });
  phone.on("os.state", (e: { state: string }) => { osUp = e.state === "up"; });
  assert.ok((await phone.request("talks.say", { talk, text: "slow sample from the fixture", key: "fixture-slow" })).message);
  await until(() => writing);
  await stop(os!);
  await until(() => !osUp);
  await until(() => completed);
  assert.equal((await phone.request("talks.open", { talk })).messages.at(-1).state, "done");
  edited.recording.state = "working";
  writeFileSync(recordingPath, JSON.stringify(edited));
  await startOs();
  await until(() => osUp);
  assert.equal((await owner.get(API + "/devices")).data.suggestReplies, true);
  assert.equal((await phone.request("boot", boot)).has.includes("suggest"), true);
  assert.equal((await phone.request("jot.list", {})).items[0].text, "Bring the sample.");
  const restored = (await phone.request("rec.get", { recording: rec.recording })).recording;
  assert.equal(restored.state, "ready");
  assert.equal(restored.speakers[0].label, "Owner edited name");
  assert.equal(transcriptions, 1);

  const voiceUpload = await phone.request("upload.begin", { for: "hear", name: "fixture.wav", mime: "audio/wav", size: sample.length });
  await phone.upload(voiceUpload.transfer, sample);
  const hearing = assert.rejects(phone.request("hear", { transfer: voiceUpload.transfer }));
  await until(() => arrived);
  assert.equal((await owner.del(API + "/devices/" + info.deviceId)).status, 200);
  await until(() => aborted);
  await hearing;
  await until(() => !existsSync(clipFolder(voiceUpload.transfer)));
  assert.deepEqual((await owner.get(API + "/devices")).data.devices, []);
  assert.equal(readFileSync(outside, "utf8"), "does not belong to the line");
});
