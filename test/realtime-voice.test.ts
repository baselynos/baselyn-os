import fs, { appendFileSync, mkdirSync, rmdirSync, unlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import type { TestContext } from "node:test";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket, { WebSocketServer } from "ws";
import { AGENT_KEY, TOKEN, client, configure, freePort, sandbox, start, stop } from "./helpers.ts";
import { createRealtimeVoiceService } from "../server/realtime-voice.ts";

const crew = [
  { id: "default", name: "Fern", role: "Editor" },
  { id: "reed", name: "Reed", role: "Planner" },
];

const servers: ChildProcess[] = [];
const httpServers: Server[] = [];
const wsServers: WebSocketServer[] = [];

after(async () => {
  for (const w of wsServers) for (const socket of w.clients) socket.terminate();
  for (const w of wsServers) await new Promise<void>((r) => w.close(() => r()));
  for (const h of httpServers) await new Promise<void>((r) => h.close(() => r()));
  for (const s of servers) await stop(s);
});

async function startMockUpstream() {
  const port = await freePort();
  const receivedHeaders: Record<string, string | string[] | undefined>[] = [];
  const receivedUrls: string[] = [];
  const receivedMessages: any[] = [];
  const sockets: WebSocket[] = [];
  let onConnection: ((ws: WebSocket, req: IncomingMessage) => void) | null = null;

  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  wsServers.push(wss);
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));

  wss.on("connection", (ws, req) => {
    sockets.push(ws);
    receivedHeaders.push(req.headers);
    receivedUrls.push(req.url ?? "");
    ws.on("message", (raw) => {
      const event = JSON.parse(raw.toString("utf8"));
      receivedMessages.push(event);
      // like the real ones: each reply asked for starts, then ends
      if (event.type === "response.create") {
        const id = `resp_${receivedMessages.length}`;
        ws.send(JSON.stringify({ type: "response.created", response: { id } }));
        ws.send(JSON.stringify({ type: "response.done", response: { id, status: "completed" } }));
      }
      if (event.type === "session.update") ws.send(JSON.stringify({ type: "session.updated" }));
    });
    ws.send(JSON.stringify({ type: "session.created" }));
    onConnection?.(ws, req);
  });

  return {
    port,
    url: `ws://127.0.0.1:${port}/v1/realtime`,
    receivedHeaders,
    receivedUrls,
    receivedMessages,
    sockets,
    setHandler(fn: (ws: WebSocket, req: IncomingMessage) => void) { onConnection = fn; },
    async closeAll() {
      for (const s of sockets) try { s.close(); } catch { /* ignore */ }
    },
  };
}

async function startLocalBridgeServer(attach: (ws: WebSocket) => void) {
  const port = await freePort();
  const wss = new WebSocketServer({ host: "127.0.0.1", port });
  wsServers.push(wss);
  await new Promise<void>((resolve) => wss.once("listening", () => resolve()));
  wss.on("connection", (ws) => attach(ws));
  return { port, url: `ws://127.0.0.1:${port}` };
}

function waitForEvent<T = any>(events: any[], predicate: (ev: any) => boolean, timeoutMs = 4_000): Promise<T> {
  const startMs = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const hit = events.find(predicate);
      if (hit) return resolve(hit);
      if (Date.now() - startMs > timeoutMs) {
        return reject(new Error(`Timed out waiting for event. Seen: ${JSON.stringify(events.map((e) => e.type ?? e))}`));
      }
      setTimeout(check, 15);
    };
    check();
  });
}

test("Live Voice requires owner sign-in on HTTP and upgrade, and follows the Crew switch", async () => {
  const box = await sandbox();
  configure(box, c => { c.hermes = { api: "http://127.0.0.1:9", profiles: crew }; });
  const api = client(box);
  const path = "/os/api/voice/realtime/config";
  const call = "/os/api/voice/realtime/ws?agent=default";
  function upgrade() {
    return new Promise<string>((resolve) => {
      const ws = new WebSocket(box.base.replace("http:", "ws:") + call, {
        origin: box.base, headers: { cookie: `bwos=${TOKEN}` },
      });
      ws.once("open", () => { ws.close(); resolve("opened"); });
      ws.once("unexpected-response", (_, res) => {
        let body = "";
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve(`${res.statusCode} ${body}`));
      });
      ws.once("error", () => resolve("dropped")); // disabled features drop upgrades
    });
  }
  const unsigned = await start(box, { BWOS_TOKEN: "", BWOS_USERS: "" });
  try {
    const settings = await api.get(path);
    assert.equal(settings.status, 403);
    assert.deepEqual(settings.data, { error: "Owner sign-in is required.", plain: true });
    assert.equal((await api.patch(path, { enabled: true })).status, 403);
    assert.equal((await api.get(call)).status, 403);
    assert.equal(await upgrade(), `403 ${JSON.stringify(settings.data)}`);
  } finally { await stop(unsigned); }
  const signed = await start(box);
  servers.push(signed);
  assert.equal((await api.get(path)).status, 200);
  assert.equal((await api.put("/os/api/features", { crew: false })).status, 200);
  for (const r of [await api.get(path), await api.patch(path, { enabled: true }), await api.get(call)]) {
    assert.equal(r.status, 404);
    assert.equal(r.data.error, "this feature is off on this OS");
  }
  assert.equal(await upgrade(), "dropped");
});

test("Realtime Voice REST + WS auth gating, BYOK key masking, dedicated keys, and range checks", async () => {
  const box = await sandbox();
  configure(box, c => { c.hermes = { api: "http://127.0.0.1:9", profiles: crew }; });
  const envXaiKey = "xai-env-fallback-secret-9999";
  const srv = await start(box, { XAI_API_KEY: envXaiKey, OPENAI_API_KEY: envXaiKey });
  servers.push(srv);
  const api = client(box);

  // 1. Unauthenticated REST requests are rejected
  const unauthGet = await fetch(`${box.base}/os/api/voice/realtime/config`);
  assert.equal(unauthGet.status, 403);
  const unauthPatch = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.equal(unauthPatch.status, 403);

  // 2. Agent Bearer key is rejected even on REST (and even with owner cookie)
  const agentGet = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    headers: { authorization: `Bearer ${AGENT_KEY}`, cookie: `bwos=${TOKEN}` },
  });
  assert.equal(agentGet.status, 403);

  // 3. Unauthenticated WS upgrade is refused
  const unauthWsErr = await new Promise<string>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${box.port}/os/api/voice/realtime/ws?agent=default`);
    ws.once("open", () => { ws.close(); resolve("OPENED"); });
    ws.once("unexpected-response", (_req, res) => resolve(`HTTP_${res.statusCode}`));
    ws.once("error", (e) => resolve(`ERR_${e.message}`));
  });
  assert.notEqual(unauthWsErr, "OPENED", "unauthenticated WS upgrade must not open");

  // 4. A new OS needs its own key even with both general keys present.
  const initial = await api.get("/os/api/voice/realtime/config");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.enabled, false);
  assert.equal(initial.data.provider, "openai");
  assert.equal(initial.data.xaiVoice, "eve");
  assert.equal(initial.data.hasXaiKey, false);
  assert.equal(initial.data.xaiKeySource, "none");
  assert.equal(initial.data.hasOpenaiKey, false);
  assert.equal(initial.data.openaiKeySource, "none");
  assert.equal(initial.data.activeKeyReady, false);
  assert.equal(initial.data.openaiModel, "gpt-realtime-2.1-mini");
  assert.deepEqual(initial.data.pricing.map((price: any) => price.budgetPerMinUsd), [0.08, 0.18, 0.50]);
  assert.ok(!JSON.stringify(initial.data.pricing).includes("ChatGPT Pro"));
  assert.equal(initial.data.dailyLimitMinutes, 30);
  assert.equal(initial.data.monthlyCapUsd, 25);
  assert.ok(!JSON.stringify(initial.data).includes(envXaiKey), "raw env key must never appear in GET response");

  // 5. Validation rejects out-of-range caps and malformed keys
  for (const badPatch of [
    { dailyLimitMinutes: 0 },
    { dailyLimitMinutes: 241 },
    { monthlyCapUsd: 0 },
    { monthlyCapUsd: 501 },
    { provider: "unknown" },
    { xaiVoice: "not-a-voice" },
    { openaiModel: "gpt-bogus" },
    { xaiApiKey: "has spaces inside" },
  ]) {
    const r = await fetch(`${box.base}/os/api/voice/realtime/config`, {
      method: "PATCH",
      headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: box.base },
      body: JSON.stringify(badPatch),
    });
    assert.equal(r.status, 400, `expected 400 for ${JSON.stringify(badPatch)}`);
    const j = await r.json();
    assert.equal(j.plain, true);
  }

  // 6. Save BYOK keys: never returned, stored 0600 on disk, switches source to "settings"
  const customXai = "xai-byok-secret-1234567890";
  const customOpenai = "sk-proj-byok-secret-abcdef12345";
  const savedRes = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    method: "PATCH",
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: box.base },
    body: JSON.stringify({
      enabled: true,
      xaiApiKey: customXai,
      openaiApiKey: customOpenai,
      dailyLimitMinutes: 45,
      monthlyCapUsd: 40,
      xaiVoice: "ara",
    }),
  });
  assert.equal(savedRes.status, 200);
  const savedData = await savedRes.json();
  assert.equal(savedData.enabled, true);
  assert.equal(savedData.xaiVoice, "ara");
  assert.equal(savedData.hasXaiKey, true);
  assert.equal(savedData.xaiKeySource, "settings");
  assert.equal(savedData.hasOpenaiKey, true);
  assert.equal(savedData.openaiKeySource, "settings");
  assert.equal(savedData.dailyLimitMinutes, 45);
  assert.equal(savedData.monthlyCapUsd, 40);
  assert.ok(!JSON.stringify(savedData).includes(customXai), "raw BYOK xAI key must never appear in PATCH response");
  assert.ok(!JSON.stringify(savedData).includes(customOpenai), "raw BYOK OpenAI key must never appear in PATCH response");

  const cfgFile = join(box.dir, "data", "realtime-voice-config.json");
  assert.equal(statSync(cfgFile).mode & 0o777, 0o600, "realtime-voice-config.json must be mode 0600");

  // 7. Clearing both must leave neither provider available.
  const clearedRes = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    method: "PATCH",
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: box.base },
    body: JSON.stringify({ clearXaiKey: true, clearOpenaiKey: true }),
  });
  assert.equal(clearedRes.status, 200);
  const clearedData = await clearedRes.json();
  assert.equal(clearedData.hasXaiKey, false);
  assert.equal(clearedData.xaiKeySource, "none");
  assert.equal(clearedData.activeKeyReady, false);
  assert.equal((await api.get("/os/api/voice/realtime/ws?agent=default")).status, 503);
  const switched = await api.patch("/os/api/voice/realtime/config", { provider: "xai" });
  assert.equal(switched.data.activeKeyReady, false);
  assert.equal((await api.get("/os/api/voice/realtime/config")).data.provider, "xai");
  assert.equal((await api.get("/os/api/voice/realtime/ws?agent=default")).status, 503);

  // 8. Demo-mode upgrade flag is rejected even with valid owner cookie
  const demoWsStatus = await new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${box.port}/os/api/voice/realtime/ws?demo=1`, {
      headers: { cookie: `bwos=${TOKEN}`, origin: box.base },
    });
    ws.once("open", () => { ws.close(); reject(new Error("demo WS should not open")); });
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => { /* handled via unexpected-response */ });
  });
  assert.equal(demoWsStatus, 403);
});

test("a call names only Baselyn unless this is the OS those apps belong to, and offers Redlyn only where it's set up", async t => {
  const told = async (extra: Record<string, unknown>) => {
    const dataDir = mkdtempSync(join(tmpdir(), "rtv-names-"));
    const upstream = await startMockUpstream();
    const service = createRealtimeVoiceService({
      agents: crew, dataDir, timezone: "UTC", ownerName: "Dale", getEnvSecret: () => undefined, getEnvValue: () => undefined,
      upstreamFactory: (target) => new WebSocket(upstream.url, { headers: target.headers }), ...extra,
    });
    service.updateConfig({ enabled: true, provider: "xai", xaiApiKey: "xai-live-test-key-0001" });
    const bridge = await startLocalBridgeServer((ws) => service.attachClient(ws));
    const browser = new WebSocket(bridge.url);
    t.after(() => { browser.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
    const update = await waitForEvent(upstream.receivedMessages, (m) => m.type === "session.update");
    return { words: update.session.instructions as string, tools: update.session.tools.map((x: any) => x.name) as string[] };
  };
  const plain = await told({ stock: false });
  assert.match(plain.words, /Baselyn OS \(pronounced "base-line"\)/);
  assert.doesNotMatch(plain.words + plain.tools.join(), /redlyn|chalklyn/i);
  const own = await told({ stock: true });
  assert.match(own.words, /Redlyn is "red-line"; Chalklyn is "chalk-line"/);
  assert.ok(!own.tools.includes("get_redlyn_location"));
});

test("xAI Grok Realtime full duplex handshake, audio relay, barge-in, live tools (asks/quotas/Redlyn), and $0.08/min usage ledger", async t => {
  const logs: unknown[] = [];
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logs.push(args); });
  }
  const dataDir = mkdtempSync(join(tmpdir(), "bwos-rtv-xai-"));
  // Seed real quota jsonl files for get_ai_quota_status
  writeFileSync(join(dataDir, "ai-spend-quota.jsonl"), JSON.stringify({ at: "2026-12-14T18:00:00Z", weeklyUsedPct: 42 }) + "\n");
  writeFileSync(join(dataDir, "claude-plan.jsonl"), JSON.stringify({ at: "2026-12-14T18:05:00Z", limits: [{ name: "Current session", used: 18 }] }) + "\n");
  writeFileSync(join(dataDir, "google-plan.jsonl"), JSON.stringify({ at: "2026-12-14T18:10:00Z", groups: [{ name: "Pro", left: 0.77 }] }) + "\n");

  // Local mock Redlyn assistant status server returning coarse + opt-in precise location
  const redlynPort = await freePort();
  let redlynAuthHeader = "";
  let shared: unknown = true;
  let status = "at_work", asOf = "2026-12-14T18:00:00Z";
  let stale: boolean | null = false;
  const redlynServer = createServer((req, res) => {
    if (req.url === "/api/assistant/status") {
      redlynAuthHeader = String(req.headers.authorization ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        shared, status, asOf, stale,
        precise: { placeName: "SampleMarker", area: "PrivateMarker", lat: 12.345678, lng: 45.678912, accuracy: 3.14159 },
        area: "PrivateMarker", coordinates: [12.345678, 45.678912],
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  httpServers.push(redlynServer);
  await new Promise<void>((resolve) => redlynServer.listen(redlynPort, "127.0.0.1", () => resolve()));

  const upstream = await startMockUpstream();
  let capturedTargetUrl = "";
  let capturedTargetHeaders: Record<string, string> = {};
  let fakeNow = Date.parse("2026-12-14T20:00:00.000Z");

  const service = createRealtimeVoiceService({
    agents: crew, dataDir,
    timezone: "UTC",
    ownerName: "Dale",
    now: () => fakeNow,
    getEnvSecret: (name) => (name === "REDLYN_ASSISTANT_KEY" ? "redlyn-test-secret" : undefined),
    getEnvValue: (name) => (name === "REDLYN_ASSISTANT_URL" ? `http://127.0.0.1:${redlynPort}` : undefined),
    upstreamFactory: (target) => {
      capturedTargetUrl = target.url;
      capturedTargetHeaders = target.headers;
      return new WebSocket(upstream.url, { headers: target.headers });
    },
    toolHandlers: {
      get_open_asks: async () => ({
        count: 1,
        asks: [{ id: "ASK-1234ABCD", agent: "Otto", kind: "go", title: "Run nightly backup check" }],
      }),
    },
  });

  service.updateConfig({
    enabled: true,
    provider: "xai",
    xaiVoice: "eve",
    xaiApiKey: "xai-live-test-key-0001",
    bargeIn: true,
    pushToTalk: false,
  });

  assert.equal(service.getStatus().redlynConfigured, true);

  let upstreamWs: WebSocket | null = null;
  upstream.setHandler((ws) => { upstreamWs = ws; });

  const bridge = await startLocalBridgeServer((ws) => service.attachClient(ws));
  const clientEvents: any[] = [];
  const clientWs = new WebSocket(bridge.url);
  clientWs.on("message", (raw) => clientEvents.push(JSON.parse(raw.toString("utf8"))));

  // 1. Wait for session_ready + verify xAI upstream URL, Bearer auth, and session.update payload
  const ready = await waitForEvent(clientEvents, (e) => e.type === "session_ready");
  assert.equal(ready.provider, "xai");
  assert.equal(ready.voice, "eve");
  assert.equal(ready.budgetPerMinUsd, 0.08);
  assert.equal(capturedTargetUrl, "wss://api.x.ai/v1/realtime");
  assert.equal(capturedTargetHeaders.Authorization, "Bearer xai-live-test-key-0001");
  assert.equal(capturedTargetHeaders["OpenAI-Beta"], undefined, "xAI must not send OpenAI-Beta header");

  const sessionUpdate = await waitForEvent(upstream.receivedMessages, (m) => m.type === "session.update");
  assert.equal(sessionUpdate.session.voice, "Eve");
  const format = { type: "audio/pcm", rate: 24000 };
  assert.deepEqual(sessionUpdate.session.audio, { input: { format }, output: { format } });
  assert.deepEqual(sessionUpdate.session.turn_detection, { type: "server_vad" });
  assert.match(sessionUpdate.session.instructions, /3–5 word update/i);
  assert.deepEqual(
    sessionUpdate.session.tools.map((t: any) => t.name),
    ["get_open_asks", "get_recent_channel_updates", "get_ai_quota_status", "get_projects_summary", "get_redlyn_location"],
  );

  // 2. Client -> Upstream audio relay & Upstream -> Client audio relay
  const samplePcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]).toString("base64");
  clientWs.send(JSON.stringify({ type: "audio", pcm16: samplePcm }));
  const appended = await waitForEvent(upstream.receivedMessages, (m) => m.type === "input_audio_buffer.append");
  assert.equal(appended.audio, samplePcm);

  upstreamWs!.send(JSON.stringify({ type: "response.output_audio.delta", delta: samplePcm }));
  const audioBack = await waitForEvent(clientEvents, (e) => e.type === "audio");
  assert.equal(audioBack.pcm16, samplePcm);
  await waitForEvent(clientEvents, (e) => e.type === "state" && e.state === "speaking");

  // 3. Barge-in event immediately flushes playback on client
  upstreamWs!.send(JSON.stringify({ type: "input_audio_buffer.speech_started" }));
  await waitForEvent(clientEvents, (e) => e.type === "barge_in");

  // 4. Live tool calls: get_open_asks, get_ai_quota_status, get_redlyn_location
  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done",
    call_id: "call_asks_1",
    name: "get_open_asks",
    arguments: "{}",
  }));
  const asksOut = await waitForEvent(upstream.receivedMessages, (m) => m.type === "conversation.item.create" && m.item?.call_id === "call_asks_1");
  assert.equal(asksOut.item.type, "function_call_output");
  assert.equal(JSON.parse(asksOut.item.output).asks[0].id, "ASK-1234ABCD");
  await waitForEvent(clientEvents, (e) => e.type === "tool_status" && e.callId === "call_asks_1" && e.state === "done");

  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done",
    call_id: "call_quota_1",
    name: "get_ai_quota_status",
    arguments: "{}",
  }));
  const quotaOut = await waitForEvent(upstream.receivedMessages, (m) => m.type === "conversation.item.create" && m.item?.call_id === "call_quota_1");
  const quotaJson = JSON.parse(quotaOut.item.output);
  assert.equal(quotaJson.codex.weeklyUsedPct, 42);
  assert.equal(quotaJson.claude.limits[0].used, 18);
  assert.equal(quotaJson.google.groups[0].left, 0.77);

  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done",
    call_id: "call_redlyn_1",
    name: "get_redlyn_location",
    arguments: "{}",
  }));
  const redlynOut = await waitForEvent(upstream.receivedMessages, (m) => m.type === "conversation.item.create" && m.item?.call_id === "call_redlyn_1");
  const redlynJson = JSON.parse(redlynOut.item.output);
  assert.equal(redlynAuthHeader, "Bearer redlyn-test-secret");
  const label = await waitForEvent(clientEvents, (e) => e.type === "tool_status" && e.callId === "call_redlyn_1" && e.state === "done");
  assert.deepEqual(redlynJson, { shared: true, status: "at_work", asOf, fresh: true });
  assert.equal(label.summary, "At work");

  status = "PrivateMarker";
  asOf = "2026-02-30T18:00:00Z";
  stale = null;
  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done", name: "get_redlyn_location", call_id: "unknown", arguments: "{}",
  }));
  const unknown = await waitForEvent(upstream.receivedMessages, m => m.item?.call_id === "unknown");
  assert.deepEqual(JSON.parse(unknown.item.output), { shared: true, status: "unknown", asOf: null, fresh: false });
  shared = "true"; // only a literal boolean true counts
  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done", name: "get_redlyn_location", call_id: "off", arguments: "{}",
  }));
  const off = await waitForEvent(upstream.receivedMessages, (m) => m.item?.call_id === "off");
  assert.deepEqual(JSON.parse(off.item.output), { shared: false });
  const offLabel = await waitForEvent(clientEvents, e => e.callId === "off" && e.state === "done");
  assert.equal(offLabel.summary, "Sharing off");
  await waitForEvent(upstream.receivedMessages, () => upstream.receivedMessages.filter(m => m.type === "response.create").length === 5);
  const responseCreates = upstream.receivedMessages.filter((m) => m.type === "response.create");
  assert.equal(responseCreates.length, 5, "each tool call roundtrip triggers response.create");

  // 5. Advance fake clock by 60 seconds, end session, and verify exact $0.08/min usage ledger entry
  fakeNow += 60_000;
  const closed = new Promise<void>((resolve) => clientWs.once("close", () => resolve()));
  clientWs.send(JSON.stringify({ type: "end" }));
  await closed;

  const entries = service.readUsageEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].provider, "xai");
  assert.equal(entries[0].voice, "eve");
  assert.equal(entries[0].durationSec, 60);
  assert.equal(entries[0].estUsd, 0.08);
  assert.equal(entries[0].toolCalls, 5);
  assert.equal(entries[0].endReason, "client_hangup");

  const rawLedger = readFileSync(service.usageFile, "utf8").trim();
  assert.ok(!/SampleMarker|PrivateMarker|12[.]345678|45[.]678912|3[.]14159/.test(
    JSON.stringify([upstream.receivedMessages, clientEvents, logs, rawLedger]),
  ));
  assert.equal(rawLedger.split("\n").length, 1);
  assert.equal(statSync(service.usageFile).mode & 0o777, 0o600);
});

test("OpenAI Realtime handshake (model query and current audio session), tool roundtrip, transcript relay, and usage logging", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "bwos-rtv-openai-"));
  const upstream = await startMockUpstream();
  let capturedTargetUrl = "";
  let capturedTargetHeaders: Record<string, string> = {};
  let fakeNow = Date.parse("2026-12-14T21:00:00.000Z");

  const service = createRealtimeVoiceService({
    agents: crew, dataDir,
    timezone: "UTC",
    now: () => fakeNow,
    upstreamFactory: (target) => {
      capturedTargetUrl = target.url;
      capturedTargetHeaders = target.headers;
      return new WebSocket(upstream.url, { headers: target.headers });
    },
    toolHandlers: {
      get_projects_summary: async () => ({
        count: 2,
        projects: [
          { id: "baselyn", name: "Baselyn OS", status: "active", openTasks: 4, nextTasks: ["Ship live voice"] },
          { id: "redlyn", name: "Redlyn", status: "active", openTasks: 2, nextTasks: ["Build 11"] },
        ],
      }),
    },
  });

  service.updateConfig({
    enabled: true,
    provider: "openai",
    openaiModel: "gpt-realtime-2.1-mini",
    openaiVoice: "coral",
    openaiApiKey: "sk-live-openai-test-0002",
  });

  let upstreamWs: WebSocket | null = null;
  upstream.setHandler((ws) => { upstreamWs = ws; });

  const bridge = await startLocalBridgeServer((ws) => service.attachClient(ws));
  const clientEvents: any[] = [];
  const clientWs = new WebSocket(bridge.url);
  clientWs.on("message", (raw) => clientEvents.push(JSON.parse(raw.toString("utf8"))));

  const ready = await waitForEvent(clientEvents, (e) => e.type === "session_ready");
  assert.equal(ready.provider, "openai");
  assert.equal(ready.model, "gpt-realtime-2.1-mini");
  assert.equal(ready.voice, "coral");
  assert.equal(ready.budgetPerMinUsd, 0.18);
  assert.equal(capturedTargetUrl, "wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini");
  assert.equal(capturedTargetHeaders.Authorization, "Bearer sk-live-openai-test-0002");
  assert.equal(capturedTargetHeaders["OpenAI-Beta"], undefined);

  const sessionUpdate = await waitForEvent(upstream.receivedMessages, (m) => m.type === "session.update");
  const format = { type: "audio/pcm", rate: 24000 };
  assert.deepEqual(sessionUpdate.session, {
    type: "realtime", instructions: sessionUpdate.session.instructions, output_modalities: ["audio"],
    audio: {
      input: {
        format, noise_reduction: { type: "far_field" },
        transcription: { model: "gpt-transcribe", keywords: sessionUpdate.session.audio.input.transcription.keywords },
        turn_detection: { type: "semantic_vad", eagerness: "auto", create_response: false, interrupt_response: false },
      },
      output: { format, voice: "coral" },
    },
    tools: sessionUpdate.session.tools, tool_choice: "auto",
  });
  assert.ok(crew.every(a => sessionUpdate.session.audio.input.transcription.keywords.includes(a.name)), "the names a call holds");
  assert.equal(sessionUpdate.session.tools.length, 4); // no Redlyn here, so it isn't offered

  // Transcript delta + final
  upstreamWs!.send(JSON.stringify({ type: "response.output_audio_transcript.delta", item_id: "item_1", delta: "Checking projects " }));
  upstreamWs!.send(JSON.stringify({ type: "response.output_audio_transcript.done", item_id: "item_1", transcript: "Checking projects now." }));
  await waitForEvent(clientEvents, (e) => e.type === "transcript" && e.role === "assistant" && e.final === true && e.text === "Checking projects now.");

  // Tool call via output_item.added name lookup + function_call_arguments.done
  upstreamWs!.send(JSON.stringify({
    type: "response.output_item.added",
    item: { type: "function_call", call_id: "call_proj_1", name: "get_projects_summary" },
  }));
  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done",
    call_id: "call_proj_1",
    arguments: "{\"status\":\"active\"}",
  }));
  const projOut = await waitForEvent(upstream.receivedMessages, (m) => m.type === "conversation.item.create" && m.item?.call_id === "call_proj_1");
  assert.equal(JSON.parse(projOut.item.output).count, 2);
  await waitForEvent(upstream.receivedMessages, (m) => m.type === "response.create");

  fakeNow += 120_000;
  const closed = new Promise<void>((resolve) => clientWs.once("close", () => resolve()));
  clientWs.send(JSON.stringify({ type: "end" }));
  await closed;

  const entries = service.readUsageEntries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].provider, "openai");
  assert.equal(entries[0].model, "gpt-realtime-2.1-mini");
  assert.equal(entries[0].voice, "coral");
  assert.equal(entries[0].durationSec, 120);
  assert.equal(entries[0].estUsd, 0.36);
  assert.equal(entries[0].toolCalls, 1);
});

test("Daily minutes limit and monthly USD cap block new WS sessions BEFORE opening upstream (both HTTP 429 and WS close 4029)", async () => {
  // Part A: Direct service check (daily minutes cap + monthly USD cap) with upstream spy
  const dataDir = mkdtempSync(join(tmpdir(), "bwos-rtv-cap-"));
  let upstreamOpened = 0;
  const fixedNow = Date.parse("2026-12-14T22:00:00.000Z");

  const service = createRealtimeVoiceService({
    agents: crew, dataDir,
    timezone: "UTC",
    now: () => fixedNow,
    upstreamFactory: () => {
      upstreamOpened += 1;
      throw new Error("Upstream must NOT be opened when cap is reached!");
    },
  });

  service.updateConfig({
    enabled: true,
    provider: "xai",
    xaiApiKey: "xai-cap-test-key-0001",
    dailyLimitMinutes: 2,
    monthlyCapUsd: 25,
  });

  // Seed 2 minutes used today
  writeFileSync(
    service.usageFile,
    JSON.stringify({
      at: "2026-12-14T21:00:00.000Z",
      provider: "xai",
      model: "grok-voice-realtime",
      voice: "eve",
      durationSec: 120,
      estUsd: 0.16,
      toolCalls: 0,
      endReason: "client_hangup",
    }) + "\n",
    { mode: 0o600 },
  );

  const preDaily = service.precheckUpgrade();
  assert.equal(preDaily.ok, false);
  if (!preDaily.ok) {
    assert.equal(preDaily.status, 429);
    assert.equal(preDaily.reason, "Daily Live Voice limit reached");
  }

  const bridge = await startLocalBridgeServer((ws) => service.attachClient(ws));
  const dailyClose = await new Promise<{ code: number; reason: string; events: any[] }>((resolve) => {
    const events: any[] = [];
    const ws = new WebSocket(bridge.url);
    ws.on("message", (raw) => events.push(JSON.parse(raw.toString("utf8"))));
    ws.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf8"), events }));
  });
  assert.equal(dailyClose.code, 4029);
  assert.equal(dailyClose.reason, "Daily Live Voice limit reached");
  assert.equal(dailyClose.events[0]?.code, "cap_reached");
  assert.equal(upstreamOpened, 0, "upstream must NEVER be opened when daily limit reached");

  // Raise daily limit, hit monthly USD cap instead
  service.updateConfig({ dailyLimitMinutes: 60, monthlyCapUsd: 1 });
  writeFileSync(
    service.usageFile,
    JSON.stringify({
      at: "2026-12-03T12:00:00.000Z",
      provider: "xai",
      model: "grok-voice-realtime",
      voice: "eve",
      durationSec: 800,
      estUsd: 1.07,
      toolCalls: 0,
      endReason: "client_hangup",
    }) + "\n",
    { mode: 0o600 },
  );
  const preMonth = service.precheckUpgrade();
  assert.equal(preMonth.ok, false);
  if (!preMonth.ok) {
    assert.equal(preMonth.status, 429);
    assert.equal(preMonth.reason, "Estimated monthly Live Voice budget reached");
  }
  assert.equal(upstreamOpened, 0);

  // Part B: Full server HTTP upgrade returns clean HTTP 429 BEFORE upgrading when capped
  const box = await sandbox();
  configure(box, c => { c.hermes = { api: "http://127.0.0.1:9", profiles: crew }; });
  const srv = await start(box, { XAI_API_KEY: "xai-server-cap-key-0001" });
  servers.push(srv);

  const cfgRes = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    method: "PATCH",
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: box.base },
    body: JSON.stringify({ enabled: true, provider: "xai", xaiApiKey: crypto.randomUUID(), dailyLimitMinutes: 1, monthlyCapUsd: 25 }),
  });
  assert.equal(cfgRes.status, 200);

  writeFileSync(
    join(box.dir, "data", "realtime-voice-usage.jsonl"),
    JSON.stringify({
      at: new Date().toISOString(),
      provider: "xai",
      model: "grok-voice-realtime",
      voice: "eve",
      durationSec: 65,
      estUsd: 0.0867,
      toolCalls: 0,
      endReason: "client_hangup",
    }) + "\n",
    { mode: 0o600 },
  );

  const upgradeResult = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${box.port}/os/api/voice/realtime/ws?agent=default`, {
      headers: { cookie: `bwos=${TOKEN}`, origin: box.base },
    });
    ws.once("open", () => { ws.close(); reject(new Error("capped WS upgrade should not open")); });
    ws.once("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk.toString("utf8"); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    ws.once("error", () => { /* expected after unexpected-response */ });
  });
  assert.equal(upgradeResult.status, 429);
  assert.match(upgradeResult.body, /Daily Live Voice limit reached/);
});

test("End-to-end real OS server WS upgrade relays xAI session, executes live OS asks tool, and updates usage summary", async () => {
  const upstream = await startMockUpstream();
  let upstreamWs: WebSocket | null = null;
  upstream.setHandler((ws) => { upstreamWs = ws; });

  const box = await sandbox();
  configure(box, c => { c.hermes = { api: "http://127.0.0.1:9", profiles: crew }; });
  const srv = await start(box, {
    XAI_API_KEY: "xai-e2e-server-key-987654",
    BWOS_XAI_REALTIME_URL: upstream.url,
  });
  servers.push(srv);

  // Seed a real open ask via the agent API so the live get_open_asks tool reads the real asks SQLite DB
  const askRes = await fetch(`${box.base}/os/api/agent/asks`, {
    method: "POST",
    headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "go", title: "Deploy Build 41 voice bridge" }),
  });
  assert.equal(askRes.status, 200);

  const dedicated = crypto.randomUUID();
  // Enable Live Voice via owner REST PATCH
  const enableRes = await fetch(`${box.base}/os/api/voice/realtime/config`, {
    method: "PATCH",
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: box.base },
    body: JSON.stringify({ enabled: true, provider: "xai", xaiVoice: "eve", xaiApiKey: dedicated }),
  });
  assert.equal(enableRes.status, 200);

  // The HTTP upgrade itself refuses absent/unknown profiles, before the relay.
  for (const query of ["", "?agent=outsider&name=Fern"]) {
    const refused = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${box.port}/os/api/voice/realtime/ws${query}`, {
        headers: { cookie: `bwos=${TOKEN}`, origin: box.base },
      });
      socket.once("open", () => { socket.close(); reject(new Error("Unexpected call")); });
      socket.once("unexpected-response", (_req, res) => { res.resume(); resolve(res.statusCode!); });
      socket.on("error", () => {});
    });
    assert.equal(refused, 403);
  }
  assert.equal(upstream.sockets.length, 0);

  // Open owner-authenticated WebSocket directly against server/index.ts
  const events: any[] = [];
  const clientWs = new WebSocket(`ws://127.0.0.1:${box.port}/os/api/voice/realtime/ws?agent=default`, {
    headers: { cookie: `bwos=${TOKEN}`, origin: box.base },
  });
  clientWs.on("message", (raw) => events.push(JSON.parse(raw.toString("utf8"))));

  const ready = await waitForEvent(events, (e) => e.type === "session_ready");
  assert.equal(ready.provider, "xai");
  assert.equal(ready.voice, "eve");
  assert.ok(upstream.receivedHeaders[0]?.authorization === `Bearer ${dedicated}`);

  // Trigger real server-side get_open_asks tool from mock xAI upstream
  await waitForEvent(upstream.receivedMessages, (m) => m.type === "session.update");
  upstreamWs!.send(JSON.stringify({
    type: "response.function_call_arguments.done",
    call_id: "e2e_ask_1",
    name: "get_open_asks",
    arguments: "{}",
  }));
  const toolOut = await waitForEvent(upstream.receivedMessages, (m) => m.type === "conversation.item.create" && m.item?.call_id === "e2e_ask_1");
  const parsedOut = JSON.parse(toolOut.item.output);
  assert.equal(parsedOut.count, 1);
  assert.equal(parsedOut.asks[0].title, "Deploy Build 41 voice bridge");

  async function lookup(channel: string) {
    upstreamWs!.send(JSON.stringify({ type: "response.function_call_arguments.done",
      name: "get_recent_channel_updates", call_id: channel, arguments: JSON.stringify({ channel }) }));
    const result = await waitForEvent(upstream.receivedMessages, (m) => m.item?.call_id === channel);
    return JSON.parse(result.item.output);
  }
  assert.deepEqual(await lookup("  "), { message: "Channel not found." });
  assert.deepEqual(await lookup("missing"), { message: "Channel not found." });
  const ambiguous = await lookup("re");
  assert.deepEqual(ambiguous.candidates.map((c: any) => c.slug).sort(), ["recaps", "research"]);
  assert.equal(ambiguous.channels, undefined);
  assert.deepEqual((await lookup("ReCaps")).channels.map((c: any) => c.slug), ["recaps"]);

  // Hang up and verify real REST GET reflects the recorded call
  const closed = new Promise<void>((resolve) => clientWs.once("close", () => resolve()));
  clientWs.send(JSON.stringify({ type: "end" }));
  await closed;

  const afterRes = await fetch(`${box.base}/os/api/voice/realtime/config`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(afterRes.status, 200);
  const afterData = await afterRes.json();
  assert.equal(afterData.usage.todaySessions, 1);
  assert.ok(afterData.usage.todayUsd > 0);
});

class CallSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  events: any[] = [];
  send(raw: string) { this.events.push(JSON.parse(raw)); }
  receive(event: object) { this.emit("message", JSON.stringify(event)); }
  close() { this.readyState = WebSocket.CLOSED; this.emit("close", 1000); }
  socket() { return this as unknown as WebSocket; }
}

function fakeCall(t: TestContext, patch: Record<string, unknown> = {}, startAt = "2026-12-14T19:00:00Z") {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: Date.parse(startAt) });
  const dataDir = mkdtempSync(join(tmpdir(), "bwos-voice-clock-"));
  const providers: CallSocket[] = [];
  const options = {
    agents: crew, dataDir, timezone: "America/Los_Angeles",
    upstreamFactory: () => {
      const socket = new CallSocket();
      providers.push(socket);
      return socket.socket();
    },
  };
  const service = createRealtimeVoiceService(options);
  service.updateConfig({ enabled: true, provider: "openai", openaiApiKey: crypto.randomUUID(), ...patch });
  function connect(agent = "default") {
    const browser = new CallSocket();
    service.attachClient(browser.socket(), agent);
    t.after(() => browser.close());
    return browser;
  }
  const tick = (ms: number) => t.mock.timers.tick(ms);
  return { service, connect, tick, providers, options };
}

test("refused upgrades show a next step and log only a status and recognized word", async t => {
  const logs: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { logs.push(args); });
  const port = await freePort();
  let status = 0, code = "";
  const refusal = createServer((_, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code, message: "private marker", audio: "private marker" } }));
  });
  httpServers.push(refusal);
  await new Promise<void>(resolve => refusal.listen(port, "127.0.0.1", resolve));
  const dataDir = mkdtempSync(join(tmpdir(), "bwos-voice-refused-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const service = createRealtimeVoiceService({
    dataDir, agents: crew, upstreamFactory: () => new WebSocket(`ws://127.0.0.1:${port}`),
  });
  service.updateConfig({ enabled: true, openaiApiKey: crypto.randomUUID() });
  for (const [http, word, expected] of [
    [401, "invalid_api_key", /refused your key.*Settings/],
    [429, "credit_balance_exhausted", /credit.*limit.*billing/],
    [429, "rate_limit_exceeded", /credit.*limit.*billing/],
    [403, "model_not_found", /refused the setup.*model/],
    [503, "private_marker", /reach the provider.*Try again/],
  ] as const) {
    status = http;
    code = word;
    const browser = new CallSocket();
    service.attachClient(browser.socket());
    const failed = await waitForEvent(browser.events, e => e.fatal);
    assert.match(failed.message, expected);
    assert.ok(!failed.message.includes(word) && !failed.message.includes(String(status)));
    assert.ok(!JSON.stringify([browser.events, logs]).includes("private"));
    assert.deepEqual(logs.splice(0), [http === 503 ? ["live voice:", http] : ["live voice:", http, word]]);
    assert.equal(browser.readyState, WebSocket.CLOSED);
  }
  assert.equal(service.readUsageEntries().length, 0);
});

test("provider failures during setup and after acceptance stay plain and close once", t => {
  const logs: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => { logs.push(args); });
  const { connect, providers, tick, service } = fakeCall(t);
  for (const [word, expected] of [
    ["authentication_error", /refused your key/], ["credit_balance_exhausted", /credit/],
    ["invalid_request_error", /refused the setup/], ["server_error", /reach the provider/],
  ] as const) {
    const browser = connect();
    const provider = providers.at(-1)!;
    provider.receive({ type: "session.created" });
    provider.receive({ type: "error", error: { type: word, message: "private marker" } });
    if (word === "invalid_request_error") { // it gets one more try, with the plain setup
      assert.equal(browser.readyState, WebSocket.OPEN);
      assert.deepEqual(provider.events.at(-1).session.audio.input, { format: { type: "audio/pcm", rate: 24000 },
        transcription: { model: "whisper-1" }, turn_detection: { type: "server_vad", interrupt_response: true } });
      assert.deepEqual(logs.splice(0), [["live voice: setup refused, trying the plain one:", word]]);
      provider.receive({ type: "error", error: { type: word, message: "private marker" } });
    }
    assert.match(browser.events.at(-1).message, expected);
    assert.deepEqual(logs.splice(0), [["live voice:", word]]);
    assert.ok(!JSON.stringify(browser.events).includes("private"));
  }
  const browser = connect();
  const provider = providers.at(-1)!;
  provider.receive({ type: "session.created" });
  provider.receive({ type: "session.updated" });
  tick(3000);
  provider.receive({ type: "response.done", response: { status: "failed",
    status_details: { error: { code: "insufficient_quota", message: "private marker" } } } });
  assert.match(browser.events.at(-1).message, /credit/);
  assert.equal(browser.events.at(-1).fatal, true);
  assert.equal(browser.readyState, WebSocket.CLOSED);
  assert.deepEqual(logs, [["live voice:", "insufficient_quota"]]);
  assert.deepEqual(service.readUsageEntries().map(e => e.durationSec), [3]);
});

test("setup requires acceptance, refuses overlap and times out without charging", (t) => {
  const { service, connect, tick, providers } = fakeCall(t);
  const browser = connect();
  const provider = providers[0];
  provider.emit("open");
  provider.receive({ type: "session.updated" });
  assert.deepEqual(provider.events, []);
  provider.receive({ type: "session.created" });
  provider.receive({ type: "session.created" });
  browser.receive({ type: "audio", pcm16: "sample" });
  provider.receive({ type: "response.done" });
  assert.deepEqual(browser.events.map(e => e.state), ["connecting"]);
  assert.deepEqual(provider.events.map(e => e.type), ["session.update"]);
  const other = connect();
  assert.equal(other.events[0].code, "busy");
  assert.equal(providers.length, 1);
  tick(16_000);
  assert.equal(provider.readyState, WebSocket.CLOSED);
  assert.match(browser.events.at(-1).message, /try again/i);
  assert.equal(service.readUsageEntries().length, 0);
  const retry = connect();
  providers[1].receive({ type: "session.created" });
  for (let i = 0; i < 2; i++) providers[1].receive({ type: "error", error: { message: "example" } });
  assert.equal(retry.events.at(-1).fatal, true);
  assert.equal(service.readUsageEntries().length, 0);
});

test("a quiet push-to-talk caller stays connected until heartbeat replies stop", (t) => {
  const { service, connect, tick, providers } = fakeCall(t, { pushToTalk: true });
  const browser = connect();
  const provider = providers[0];
  provider.receive({ type: "session.created" });
  assert.equal(provider.events[0].session.audio.input.turn_detection, null);
  tick(5_000);
  provider.receive({ type: "session.updated" });
  for (let i = 0; i < 3; i++) {
    tick(10_000);
    assert.equal(browser.events.filter(e => e.type === "ping").length, i + 1);
    browser.receive({ type: "pong" });
  }
  provider.receive({ type: "error", error: { message: "sample warning" } });
  assert.equal(browser.events.at(-1).fatal, false);
  assert.equal(provider.readyState, WebSocket.OPEN);
  tick(19_000);
  assert.equal(provider.readyState, WebSocket.OPEN);
  tick(1_000);
  assert.equal(provider.readyState, WebSocket.CLOSED);
  assert.equal(service.readUsageEntries()[0].durationSec, 50);
});

test("one failed reply leaves its warning on screen and the call goes on", t => {
  const { connect, providers } = fakeCall(t);
  const browser = connect();
  const provider = providers[0];
  provider.receive({ type: "session.created" });
  provider.receive({ type: "session.updated" });
  provider.receive({ type: "response.done", response: { status: "failed",
    status_details: { error: { code: "private_marker", message: "private marker" } } } });
  const last = browser.events.slice(-2);
  assert.deepEqual(last[0], { type: "state", state: "listening" });
  assert.equal(last[1].type, "error");
  assert.equal(last[1].fatal, false);
  assert.ok(!JSON.stringify(browser.events).includes("private"));
  assert.equal(provider.readyState, WebSocket.OPEN);
  assert.equal(browser.readyState, WebSocket.OPEN);
});

test("a call the provider ends says so and still records its time", t => {
  for (const [how, expected] of [["close", /provider ended the call/], ["error", /lost its connection/]] as const) {
    const { connect, providers, tick, service } = fakeCall(t);
    const browser = connect();
    const provider = providers[0];
    provider.receive({ type: "session.created" });
    provider.receive({ type: "session.updated" });
    tick(7000);
    if (how === "close") provider.close();
    else provider.emit("error", new Error("private marker"));
    const failed = browser.events.at(-1);
    assert.equal(failed.fatal, true);
    assert.match(failed.message, expected);
    assert.ok(!/reach the provider/.test(failed.message));
    assert.ok(!JSON.stringify(browser.events).includes("private"));
    assert.equal(browser.readyState, WebSocket.CLOSED);
    assert.deepEqual(service.readUsageEntries().map(e => e.durationSec), [7]);
    t.mock.timers.reset();
  }
});

function answered(t: TestContext, patch = {}, startAt?: string) {
  const call = fakeCall(t, patch, startAt);
  const browser = call.connect();
  const provider = call.providers[0];
  provider.receive({ type: "session.created" });
  provider.receive({ type: "session.updated" });
  const talk = (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      call.tick(1000);
      if (i % 10 === 9) browser.receive({ type: "pong" });
    }
  };
  return { ...call, browser, provider, talk };
}

test("shutdown flushes the last partial minute once before exiting", t => {
  const { service, provider, browser, talk, options } = answered(t);
  talk(73);
  service.shutdown();
  service.shutdown();
  assert.equal(provider.readyState, WebSocket.CLOSED);
  assert.equal(browser.readyState, WebSocket.CLOSED);
  assert.equal(service.precheckUpgrade().ok, false);
  const restarted = createRealtimeVoiceService(options);
  assert.deepEqual(restarted.readUsageEntries().map(e => [e.durationSec, e.endReason]),
    [[60, "checkpoint"], [13, "shutdown"]]);
  assert.equal(restarted.summarizeUsage().todaySessions, 1);
});

test("daily limit ends a call and the checkpoint survives a restart without counting calls twice", t => {
  const { service, options, browser, provider, talk, connect } = answered(t, { dailyLimitMinutes: 2 });
  talk(65);
  assert.equal(connect().events[0].code, "busy");
  const restarted = createRealtimeVoiceService(options);
  assert.equal(restarted.summarizeUsage().todayMinutes, 1);
  assert.equal(restarted.summarizeUsage().remainingTodayMinutes, 1);
  talk(55);
  assert.equal(provider.readyState, WebSocket.CLOSED);
  assert.match(browser.events.at(-1).message, /daily/i);
  assert.equal(service.summarizeUsage().todaySessions, 1);
  assert.equal(service.summarizeUsage().todayMinutes, 2);
  assert.equal(restarted.precheckUpgrade().ok, false);
});

test("a running call uses the high estimate and picks up newly saved spend", t => {
  const { service, provider, talk, browser } = answered(t, { monthlyCapUsd: 1 });
  talk(10);
  appendFileSync(service.usageFile, JSON.stringify({
    at: new Date().toISOString(), durationSec: 0, estUsd: 0.94,
  }) + "\n");
  talk(9);
  assert.equal(provider.readyState, WebSocket.OPEN);
  talk(1);
  assert.equal(provider.readyState, WebSocket.CLOSED);
  assert.match(browser.events.at(-1).message, /estimated monthly/i);
  assert.equal(service.summarizeUsage().monthUsd, 1);
});

for (const [name, date, monthSec] of [
  ["midnight", "2026-07-10T06:59:39.500Z", 35],
  ["month end", "2027-01-01T07:59:39.500Z", 14.5],
] as const) {
  test(`billing splits at local ${name} and refreshes the allowance`, t => {
    const { service, talk, browser } = answered(t, { dailyLimitMinutes: 1 }, date);
    talk(35);
    const current = browser.events.filter(e => e.type === "usage_tick").at(-1);
    assert.equal(current.remainingTodayMinutes, 0.76);
    browser.close();
    const rows = service.readUsageEntries();
    assert.equal(rows[0].durationSec, 20.5);
    assert.equal(Date.parse(rows[1].at) - Date.parse(rows[0].at), 20_500);
    assert.equal(rows.slice(1).reduce((total, row) => total + row.durationSec, 0), 14.5);
    assert.equal(service.summarizeUsage().monthMinutes, Math.round(monthSec / 60 * 100) / 100);
    assert.equal(service.summarizeUsage().monthSessions, 1);
    assert.equal(service.summarizeUsage().todayMinutes, 0.24);
  });
}

test("unreadable and malformed usage block setup and stop an active call", t => {
  const { service, connect, providers, tick } = fakeCall(t);
  mkdirSync(service.usageFile);
  assert.equal(connect().events.at(-1).code, "usage_unavailable");
  rmdirSync(service.usageFile);
  for (const invalid of ["{", "{}", '{"at":"bad","durationSec":5,"estUsd":1}']) {
    writeFileSync(service.usageFile, invalid);
    assert.equal(connect().events.at(-1).code, "usage_unavailable");
  }
  assert.equal(providers.length, 0);
  unlinkSync(service.usageFile);
  const browser = connect();
  providers[0].receive({ type: "session.created" });
  providers[0].receive({ type: "session.updated" });
  writeFileSync(service.usageFile, "{");
  tick(1000);
  assert.equal(providers[0].readyState, WebSocket.CLOSED);
  assert.equal(browser.events.at(-1).code, "usage_unavailable");
  assert.equal(readFileSync(service.usageFile, "utf8"), "{");
});

test("a failed usage write refuses setup and stops a running call at its checkpoint", t => {
  const { service, connect, providers, tick } = fakeCall(t);
  const originalAppend = fs.appendFileSync;
  const append = t.mock.method(fs, "appendFileSync", () => { throw new Error("sample"); });
  syncBuiltinESMExports();
  t.after(() => { append.mock.restore(); syncBuiltinESMExports(); });
  assert.equal(connect().events.at(-1).code, "usage_unavailable");
  assert.equal(providers.length, 0);
  append.mock.mockImplementation(originalAppend);
  const browser = connect();
  providers[0].receive({ type: "session.created" });
  providers[0].receive({ type: "session.updated" });
  append.mock.mockImplementation(() => { throw new Error("sample"); });
  for (let i = 0; i < 6; i++) {
    tick(10_000);
    browser.receive({ type: "pong" });
  }
  assert.equal(providers[0].readyState, WebSocket.CLOSED);
  assert.equal(browser.events.at(-1).code, "usage_unavailable");
});

test("crew identities and provider voices come from the OS and share one daily allowance", t => {
  const { service, connect, providers, tick, options } = fakeCall(t, { dailyLimitMinutes: 1 });
  assert.equal(connect("outside").events[0].code, "unknown_agent");
  assert.equal(providers.length, 0);
  assert.throws(() => service.updateConfig({ agentId: "outside", openaiVoice: "sage" }));
  const defaults = service.getStatus().agents;
  assert.notEqual(defaults[0].xaiVoice, defaults[1].xaiVoice);
  assert.notEqual(defaults[0].openaiVoice, defaults[1].openaiVoice);
  service.updateConfig({ agentId: "reed", xaiVoice: "rex", openaiVoice: "sage", name: "Other", role: "Other" });
  const reloaded = createRealtimeVoiceService(options).getStatus();
  assert.equal(reloaded.agents[1].openaiVoice, "sage");
  assert.equal(reloaded.agents[1].xaiVoice, "rex");
  for (const [i, agent] of crew.entries()) {
    const browser = connect(agent.id);
    const provider = providers[i];
    provider.receive({ type: "session.created" });
    const { audio: { output: { voice } }, instructions } = provider.events[0].session;
    assert.ok(instructions.includes(agent.name) && instructions.includes(agent.role) && !instructions.includes("Other"));
    assert.equal(voice, i === 0 ? "coral" : "sage");
    provider.receive({ type: "session.updated" });
    assert.equal(browser.events.find(e => e.type === "session_ready").remainingTodayMinutes, i ? 0.5 : 1);
    for (let j = 0; j < 3; j++) {
      tick(10_000);
      browser.receive({ type: "pong" });
    }
    if (!i) browser.close();
    else assert.equal(provider.readyState, WebSocket.CLOSED);
  }
  assert.deepEqual(service.readUsageEntries().map(row => row.agentId), ["default", "reed"]);
  assert.equal(connect("default").events[0].code, "cap_reached");
  service.updateConfig({ provider: "xai", dailyLimitMinutes: 2, xaiApiKey: crypto.randomUUID() });
  connect("reed");
  providers[2].receive({ type: "session.created" });
  assert.equal(providers[2].events[0].session.voice, "Rex");
});
