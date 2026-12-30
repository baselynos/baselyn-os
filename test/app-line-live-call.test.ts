import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { EventEmitter } from "node:events";
import type WebSocket from "ws";
import type { CallDown } from "../server/app-line/protocol/messages.ts";
import { sandbox, useSandbox } from "./helpers.ts";

// Its own config, data and homes, set before the OS's modules load, so it never opens this checkout's data.
useSandbox(await sandbox());
const { LEAD_MS, LOST, makeLiveCalls, QUIET_MS, TOO_LONG } = await import("../server/app-line/live-call.ts");
const { CLOSE_MS, TURNED_OFF, createRealtimeVoiceService } = await import("../server/realtime-voice.ts");

const crew = [{ id: "default", name: "Fern", role: "Editor" }, { id: "reed", name: "Reed", role: "Planner" }];
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

/** The real bridge with a stand-in provider, called by made-up phones on a clock the test moves. */
function kit(t: TestContext, over: { key?: boolean } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-24T18:00:00Z") });
  const provider: Provider[] = [];
  class Provider extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    /** This provider doesn't answer a close. */
    stuck = false;
    got: any[] = [];
    send(raw: string) {
      const event = JSON.parse(raw);
      this.got.push(event);
      if (event.type === "session.update") this.say({ type: "session.updated" });
    }
    say(event: unknown) { this.emit("message", JSON.stringify(event)); }
    close() { this.readyState = 2; if (!this.stuck) this.terminate(); }
    terminate() { if (this.readyState !== 3) { this.readyState = 3; this.emit("close"); } }
    types(from = 1) { return this.got.slice(from).map(e => e.type); }
  }
  const voice = createRealtimeVoiceService({
    dataDir: mkdtempSync(join(tmpdir(), "live-call-")), timezone: "UTC", agents: crew, ownerName: "Sam",
    getEnvSecret: () => undefined, getEnvValue: () => undefined,
    upstreamFactory: () => { const p = new Provider(); provider.push(p); return p as unknown as WebSocket; },
  });
  voice.updateConfig({ enabled: true, ...(over.key === false ? {} : { openaiApiKey: "made-up-test-key" }) });
  const down: { device: string; call: string; ev: CallDown }[] = [];
  const calls = makeLiveCalls({ precheck: voice.precheckUpgrade, settled: voice.settled, attach: voice.attachClient }, (device, p) => down.push({ device, ...p }));
  const open = async (device = "phone-a", hold?: boolean, agent = "default") => {
    const abort = new AbortController();
    const { call } = await calls.start(device, { agent, ...(hold === undefined ? {} : { hold }) }, abort.signal);
    await flush();
    const up = provider.at(-1)!;
    up.say({ type: "session.created" });
    let n = 0;
    return { call, up, abort, send: (...ups: any[]) => calls.send(device, { call, n: n++, up: ups }) };
  };
  const types = () => down.map(d => d.ev.type === "state" ? d.ev.state : d.ev.type);
  const sound = () => down.reduce((sum, d) => sum + (d.ev.type === "audio" ? Buffer.byteLength(d.ev.pcm16, "base64") : 0), 0);
  return { t, voice, provider, down, calls, open, types, sound };
}
const { b64, talk } = await import("./call-voice.ts");
const pcm = (ms: number, byte = 1) => Buffer.alloc(ms * 48, byte).toString("base64");

test("a phone's call reaches the provider, and its events reach only that phone", async t => {
  const k = kit(t), a = await k.open();
  assert.deepEqual(k.types(), ["connecting", "ready", "listening"]);
  a.send({ type: "audio", pcm16: pcm(100) }, { type: "beat" });
  a.up.say({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "What's open?" });
  assert.deepEqual(a.up.got.slice(1), [{ type: "input_audio_buffer.append", audio: pcm(100) }], "a beat goes no further");
  assert.deepEqual(k.down.at(-1), { device: "phone-a", call: a.call, ev: { type: "words", from: "you", id: "i1", text: "What's open?", whole: true } });
  assert.ok(k.down.every(d => d.device === "phone-a" && d.call === a.call));
  assert.ok(!JSON.stringify(k.down).includes("made-up-test-key"));
});

test("a long reply goes out at speaking speed, whole, with its words and its end kept in order", async t => {
  const k = kit(t), a = await k.open();
  k.down.length = 0;
  // Ten seconds of speech written in one go, in odd-sized parts.
  const speech = Buffer.from(Array.from({ length: 480_000 }, (_, i) => i % 251));
  for (let at = 0; at < speech.length; at += 7_002) a.up.say({ type: "response.output_audio.delta", delta: speech.subarray(at, at + 7_002).toString("base64") });
  a.up.say({ type: "response.output_audio_transcript.done", item_id: "r1", transcript: "All of it." });
  a.up.say({ type: "response.done", response: { status: "completed" } });
  const lead = k.sound() / 48;
  assert.ok(lead >= LEAD_MS && lead <= LEAD_MS + 200, `${lead} ms at once`);
  assert.ok(!k.types().includes("listening"), "it is still speaking");
  for (let s = 1; s <= 5; s++) {
    a.send({ type: "beat" });
    for (let i = 0; i < 20; i++) t.mock.timers.tick(50);
    assert.ok(k.sound() / 48 <= s * 1000 + LEAD_MS + 200, "never far ahead of the ear");
    assert.ok(k.sound() / 48 >= s * 1000 + LEAD_MS - 200, "never behind it");
  }
  for (let i = 0; i < 100; i++) { if (i % 20 === 0) a.send({ type: "beat" }); t.mock.timers.tick(50); }
  assert.deepEqual(Buffer.concat(k.down.flatMap(d => d.ev.type === "audio" ? [Buffer.from(d.ev.pcm16, "base64")] : [])), speech, "every byte, in order");
  const order = k.types().filter(type => type !== "usage");
  assert.deepEqual(order.slice(-2), ["words", "listening"]);
  assert.equal(order[0], "speaking");
});

test("talking over a reply drops what was not heard yet, on the OS and on the phone", async t => {
  const k = kit(t), a = await k.open();
  a.up.say({ type: "response.created" });
  a.up.say({ type: "response.output_audio.delta", delta: pcm(8_000) });
  a.up.say({ type: "response.output_audio_transcript.done", item_id: "r1", transcript: "Never heard." });
  k.down.length = 0;
  a.up.say({ type: "input_audio_buffer.speech_started" });
  assert.deepEqual(k.types(), [], "a sound alone doesn't stop her");
  a.send({ type: "audio", pcm16: b64(talk(500)) });
  assert.deepEqual(k.types(), ["flush", "listening"], "their voice does");
  a.send({ type: "beat" });
  for (let i = 0; i < 100; i++) t.mock.timers.tick(50);
  assert.equal(k.sound(), 0);
  assert.ok(!JSON.stringify(k.down).includes("Never heard"));
});

test("Hold to Talk: chosen for one call, changed inside it, and nothing to cancel is never cancelled", async t => {
  const k = kit(t), a = await k.open("phone-a", true);
  const turn = (event: any) => event.session.audio.input.turn_detection;
  assert.equal(turn(a.up.got[0]), null);
  assert.equal(k.voice.getStatus().pushToTalk, false, "the OS setting stays as it is");
  assert.ok(k.down.some(d => d.ev.type === "ready" && d.ev.hold));
  a.send({ type: "interrupt" });
  a.send({ type: "audio", pcm16: pcm(300) }, { type: "commit" });
  assert.deepEqual(a.up.got.slice(1).map(e => e.type), ["input_audio_buffer.append", "input_audio_buffer.commit", "response.create"]);
  a.up.say({ type: "response.created" });
  a.send({ type: "interrupt" });
  assert.equal(a.up.got.at(-1).type, "response.cancel");
  a.send({ type: "mode", hold: false });
  assert.deepEqual(a.up.got.slice(-2).map(e => e.type), ["input_audio_buffer.clear", "session.update"]);
  assert.equal(turn(a.up.got.at(-1)).type, "semantic_vad");
  const before = a.up.got.length;
  a.send({ type: "mode", hold: false });
  assert.equal(a.up.got.length, before, "already so");
});

test("sends that arrive out of order run in order; a repeat runs once", async t => {
  const k = kit(t), a = await k.open();
  const put = (n: number) => k.calls.send("phone-a", { call: a.call, n, up: [{ type: "audio", pcm16: pcm(10, n + 1) }] });
  put(1); put(2);
  assert.equal(a.up.got.length, 1);
  put(0); put(1); put(3);
  assert.deepEqual(a.up.got.slice(1).map(e => e.audio), [1, 2, 3, 4].map(b => pcm(10, b)));
});

test("a phone that goes quiet is hung up on, and its minutes are written down", async t => {
  const k = kit(t), a = await k.open();
  for (let s = 0; s < 30; s++) { a.send({ type: "beat" }); t.mock.timers.tick(1000); }
  assert.ok(!k.types().includes("ended"), "a muted phone that sends beats stays in the call");
  t.mock.timers.tick(QUIET_MS + 2000);
  assert.deepEqual(k.down.at(-1)!.ev, { type: "ended", say: LOST });
  assert.equal(a.up.readyState, 3, "the provider's side is closed too");
  const minutes = k.voice.getStatus().usage.todayMinutes;
  assert.ok(minutes > 0.65 && minutes < 0.8, String(minutes));
  assert.throws(() => a.send({ type: "beat" }), /That call has ended/);
  assert.ok((await k.open()).call, "and the next call goes through");
});

test("one call at a time; the same phone calling again takes over from its own last call", async t => {
  const k = kit(t), a = await k.open("phone-a");
  await assert.rejects(() => k.calls.start("phone-b", { agent: "default" }, new AbortController().signal), /already active/);
  assert.throws(() => k.calls.send("phone-b", { call: a.call, n: 0, up: [{ type: "beat" }] }), /has ended/, "nor may another phone speak in it");
  k.calls.end("phone-b", { call: a.call });
  assert.ok(!k.types().includes("ended"));
  const again = await k.open("phone-a", undefined, "reed");
  assert.equal(a.up.readyState, 3);
  assert.notEqual(again.call, a.call);
  assert.deepEqual(k.down.filter(d => d.call === a.call).at(-1)!.ev, { type: "ended", say: null });
  assert.match(again.up.got[0].session.instructions, /You are Reed/);
  k.calls.end("phone-a", { call: a.call }); // a late hang-up for the old call
  again.send({ type: "beat" });
  k.calls.end("phone-a", { call: again.call });
  assert.equal(k.types().filter(type => type === "ended").length, 2);
  assert.equal(again.up.readyState, 3);
});

test("a phone removed from the OS loses its call at once", async t => {
  const k = kit(t), a = await k.open();
  a.abort.abort();
  assert.equal(k.types().at(-1), "ended");
  assert.equal(a.up.readyState, 3);
});

test("refusals are plain sentences, and nothing odd goes through", async t => {
  const none = kit(t, { key: false });
  assert.equal(none.voice.canCall(), false);
  await assert.rejects(() => none.calls.start("phone-a", { agent: "default" }, new AbortController().signal), /Add an OpenAI key in Settings/);
  t.mock.timers.reset();
  const k = kit(t), a = await k.open();
  const before = a.up.got.length;
  for (const up of [[{ type: "audio", pcm16: "not sound!" }], [{ type: "audio", pcm16: "" }], [{ type: "text", text: "hi" }], [{ type: "end" }], [{ type: "mode" }], [null], [], Array(25).fill({ type: "beat" })])
    assert.throws(() => k.calls.send("phone-a", { call: a.call, n: 0, up: up as any }), /lost its connection/);
  assert.throws(() => k.calls.send("phone-a", { call: a.call, n: -1, up: [{ type: "beat" }] }));
  await assert.rejects(() => k.calls.start("phone-a", { agent: "nobody" }, new AbortController().signal), /Choose an agent/);
  assert.equal(a.up.got.length, before);
});

test("a phone that only repeats itself, or skips one, is as quiet as one that says nothing", async t => {
  for (const n of [0, 7]) {
    const k = kit(t), a = await k.open();
    if (!n) a.send({ type: "beat" });
    for (let s = 0; s < 20 && !k.types().includes("ended"); s++) {
      if (s % 5 === 0) k.calls.send("phone-a", { call: a.call, n, up: [{ type: "beat" }] });
      t.mock.timers.tick(1000);
    }
    assert.deepEqual(k.down.at(-1)!.ev, { type: "ended", say: LOST });
    assert.equal(a.up.readyState, 3);
    t.mock.timers.reset();
  }
});

test("a call that ended leaves nothing behind on the phone's session", async t => {
  const k = kit(t), abort = new AbortController();
  let on = 0;
  const { addEventListener: add, removeEventListener: remove } = abort.signal;
  abort.signal.addEventListener = (...args: any[]) => { on += 1; (add as any).apply(abort.signal, args); };
  abort.signal.removeEventListener = (...args: any[]) => { on -= 1; (remove as any).apply(abort.signal, args); };
  for (let i = 0; i < 5; i++) {
    const { call } = await k.calls.start("phone-a", { agent: "default" }, abort.signal);
    await flush();
    assert.equal(on, 1);
    k.calls.end("phone-a", { call });
    assert.equal(on, 0);
  }
  abort.abort();
  assert.equal(k.types().filter(type => type === "ended").length, 5);
});

test("the next call opens only once the last one's connection has closed; one that won't close is cut off", async t => {
  const k = kit(t), a = await k.open();
  a.up.stuck = true;
  const abort = new AbortController(), next = k.calls.start("phone-a", { agent: "default" }, abort.signal);
  await flush();
  assert.equal(a.up.readyState, 2, "asked to close");
  assert.equal(k.provider.length, 1, "and nothing new is opened beside it");
  assert.equal((k.voice.precheckUpgrade("default") as any).code, "busy", "for anyone");
  t.mock.timers.tick(CLOSE_MS);
  await next;
  await flush();
  assert.equal(a.up.readyState, 3);
  assert.equal(k.provider.length, 2);
  // One that gives up while it waits never opens.
  k.provider[1].stuck = true;
  const quit = new AbortController(), dropped = k.calls.start("phone-a", { agent: "default" }, quit.signal);
  quit.abort();
  t.mock.timers.tick(CLOSE_MS);
  await assert.rejects(dropped);
  await flush();
  assert.equal(k.provider.length, 2);
});

test("a provider that stops taking sound ends the call instead of piling it up", async t => {
  const k = kit(t), a = await k.open();
  a.up.bufferedAmount = 600 * 1024;
  a.send({ type: "audio", pcm16: pcm(100) });
  assert.equal(k.types().at(-1), "ended");
  assert.equal(a.up.readyState, 3);
});

test("talked over before it began: that reply is stopped as it starts and never heard, and the next one waits for it", async t => {
  const k = kit(t), a = await k.open("phone-a", true);
  a.send({ type: "audio", pcm16: pcm(500) }, { type: "commit" });
  a.send({ type: "interrupt" }, { type: "audio", pcm16: pcm(500) }, { type: "commit" });
  assert.equal(a.up.types().filter(x => x === "response.create").length, 1);
  k.down.length = 0;
  a.up.say({ type: "response.created" });
  assert.equal(a.up.types().at(-1), "response.cancel");
  a.up.say({ type: "response.output_audio.delta", delta: pcm(500) });
  a.up.say({ type: "response.output_audio_transcript.done", item_id: "r1", transcript: "Not wanted." });
  a.up.say({ type: "response.function_call_arguments.done", name: "get_open_asks", call_id: "old", arguments: "{}" });
  assert.deepEqual(k.types(), []);
  a.up.say({ type: "response.done", response: { status: "cancelled" } });
  assert.equal(a.up.types().at(-1), "response.create", "now the one that was asked for");
  a.up.say({ type: "response.created" });
  a.up.say({ type: "response.output_audio.delta", delta: pcm(500) });
  assert.equal(k.sound(), pcm(500).length / 4 * 3);
  // Cancelled mid-reply: what the provider still had on its way is not heard.
  a.send({ type: "interrupt" });
  k.down.length = 0;
  a.up.say({ type: "response.output_audio.delta", delta: pcm(500) });
  assert.equal(k.sound(), 0);
  // A provider that never says it has stopped does not hold the next reply back for long.
  a.send({ type: "commit" });
  assert.notEqual(a.up.types().at(-1), "response.create");
  t.mock.timers.tick(2_000);
  assert.equal(a.up.types().at(-1), "response.create");
});

test("a lookup from before the agent was talked over starts no reply of its own", async t => {
  const k = kit(t), a = await k.open("phone-a", true);
  a.up.say({ type: "response.created" });
  a.up.say({ type: "response.function_call_arguments.done", name: "get_ai_quota_status", call_id: "q", arguments: "{}" });
  a.up.say({ type: "response.done", response: { status: "completed" } });
  a.send({ type: "interrupt" });
  t.mock.timers.reset();
  for (let i = 0; i < 200 && !a.up.got.some(e => e.item?.call_id === "q"); i++) await new Promise(r => setTimeout(r, 10));
  assert.ok(a.up.got.some(e => e.item?.call_id === "q"), "the provider still gets its answer");
  assert.ok(!a.up.types().includes("response.create"));
});

test("an endless answer ends the call, and a phone that connects again leaves its call", async t => {
  const k = kit(t), a = await k.open();
  for (let i = 0; i < 50; i++) a.up.say({ type: "response.output_audio.delta", delta: pcm(10_000) });
  assert.deepEqual(k.down.at(-1)!.ev, { type: "ended", say: TOO_LONG });
  assert.equal(a.up.readyState, 3);
  const b = await k.open();
  k.calls.left("phone-b");
  assert.equal(b.up.readyState, 1);
  k.calls.left("phone-a");
  assert.deepEqual(k.down.at(-1), { device: "phone-a", call: b.call, ev: { type: "ended", say: LOST } });
  assert.equal(b.up.readyState, 3);
});

test("a start that waited its turn opens nothing once the phone has moved on or may not call any more", async t => {
  for (const [why, words] of [["left", LOST], ["again", LOST], ["off", TURNED_OFF]] as const) {
    const k = kit(t), a = await k.open();
    a.up.stuck = true;
    let on = true;
    const waiting = k.calls.start("phone-a", { agent: "default" }, new AbortController().signal, () => on);
    const refused = assert.rejects(waiting, (e: any) => (e.detail?.say ?? e.message) === words);
    if (why === "left") k.calls.left("phone-a");
    if (why === "off") on = false;
    const newer = why === "again" ? k.calls.start("phone-a", { agent: "default" }, new AbortController().signal) : null;
    t.mock.timers.tick(CLOSE_MS);
    await refused;
    await newer;
    await flush();
    assert.equal(k.provider.length, newer ? 2 : 1, why);
    t.mock.timers.reset();
  }
});

test("switching calls off, or lowering the day's limit, ends the call that is going on", async t => {
  const k = kit(t);
  let on = true;
  const { call } = await k.calls.start("phone-a", { agent: "default" }, new AbortController().signal, () => on);
  await flush();
  k.provider[0].say({ type: "session.created" });
  t.mock.timers.tick(1000);
  on = false;
  t.mock.timers.tick(1000);
  assert.deepEqual(k.down.at(-1), { device: "phone-a", call, ev: { type: "ended", say: TURNED_OFF } });
  assert.equal(k.provider[0].readyState, 3);
  const b = await k.open();
  k.voice.updateConfig({ enabled: false });
  t.mock.timers.tick(1000);
  assert.deepEqual(k.down.at(-1)!.ev, { type: "ended", say: TURNED_OFF });
  assert.equal(b.up.readyState, 3);
  k.voice.updateConfig({ enabled: true });
  const c = await k.open();
  for (let s = 0; s < 75 && c.up.readyState === 1; s++) {
    if (s === 30) k.voice.updateConfig({ dailyLimitMinutes: 1 });
    if (s % 3 === 0) c.send({ type: "beat" });
    t.mock.timers.tick(1000);
  }
  assert.equal(c.up.readyState, 3);
  assert.match((k.down.at(-1)!.ev as any).say, /daily/i);
  const minutes = k.voice.getStatus().usage.todayMinutes;
  assert.ok(minutes >= 0.99 && minutes < 1.05, String(minutes));
});

test("nothing late of a reply that was talked over is heard, in either way of talking", async t => {
  const k = kit(t), a = await k.open("phone-a", false);
  const delta = (id: string) => a.up.say({ type: "response.output_audio.delta", response_id: id, delta: pcm(100) });
  a.up.say({ type: "response.created", response: { id: "old" } });
  delta("old");
  k.down.length = 0;
  a.up.say({ type: "input_audio_buffer.speech_started" });
  a.send({ type: "audio", pcm16: b64(talk(500)) });
  delta("old");
  assert.equal(k.sound(), 0, "Hands Free");
  a.up.say({ type: "response.created", response: { id: "new" } });
  delta("old");
  delta("new");
  assert.equal(k.sound(), 4_800, "only the new one");
  a.send({ type: "mode", hold: true }, { type: "interrupt" }, { type: "commit" });
  k.down.length = 0;
  t.mock.timers.tick(2_001);
  assert.equal(a.up.types().at(-1), "response.create");
  delta("new");
  assert.equal(k.sound(), 0, "Hold to Talk, long after");
  a.up.say({ type: "response.created", response: { id: "next" } });
  a.up.say({ type: "response.done", response: { id: "new", status: "cancelled" } });
  a.up.say({ type: "error", error: { code: "response_cancel_not_active" } });
  delta("next");
  assert.equal(k.sound(), 4_800);
  a.send({ type: "interrupt" });
  assert.equal(a.up.types().at(-1), "response.cancel", "and that one can still be stopped");
});
