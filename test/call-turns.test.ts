// Hands Free: what stops the agent, what gets an answer, and what is let go by (server/call-ear.ts and the bridge).
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { WebSocket } from "ws";
import { b64, bang, clink, hum, quiet, softer, talk } from "./call-voice.ts";

process.env.BWOS_DATA = mkdtempSync(join(tmpdir(), "call-turns-"));
const { callsFor, isMurmur, makeEar, saidWords } = await import("../server/call-ear.ts");
const { createRealtimeVoiceService } = await import("../server/realtime-voice.ts");

/** The real bridge, on a clock the test moves. */
function call(t: TestContext, patch: Record<string, unknown> = {}, toolHandlers: Record<string, () => Promise<unknown>> = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-24T18:00:00Z") });
  class End extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    got: any[] = [];
    send(raw: string) { this.got.push(JSON.parse(raw)); }
    say(event: unknown) { this.emit("message", JSON.stringify(event)); }
    close() { this.readyState = 3; this.emit("close"); }
    terminate() { this.close(); }
    since(n: number) { return this.got.slice(n).map(e => e.type); }
  }
  const up = new End(), me = new End();
  const service = createRealtimeVoiceService({
    dataDir: mkdtempSync(join(tmpdir(), "call-turns-")), timezone: "UTC", agents: [{ id: "default", name: "Fern" }], ownerName: "Sam",
    getEnvSecret: () => undefined, getEnvValue: () => undefined, upstreamFactory: () => up as unknown as WebSocket,
    toolHandlers: toolHandlers as any,
  });
  service.updateConfig({ enabled: true, openaiApiKey: "made-up-test-key", ...patch });
  service.attachClient(me as unknown as WebSocket);
  up.say({ type: "session.created" });
  up.say({ type: "session.updated" });
  t.after(() => me.close());
  let items = 0, replies = 0;
  const k = {
    up, me,
    pass: (ms: number) => t.mock.timers.tick(ms),
    hear(...sounds: Buffer[]) { for (const s of sounds) for (let at = 0; at < s.length; at += 4_800) me.say({ type: "audio", pcm16: b64(s.subarray(at, at + 4_800)) }); },
    /** The provider hears a sound begin; the sound; it ends. Its name, for the words. */
    sound(...sounds: Buffer[]) {
      const item = `i${++items}`;
      up.say({ type: "input_audio_buffer.speech_started", item_id: item });
      k.hear(...sounds);
      up.say({ type: "input_audio_buffer.speech_stopped", item_id: item });
      up.say({ type: "input_audio_buffer.committed", item_id: item });
      return item;
    },
    words: (item: string, transcript: string) => up.say({ type: "conversation.item.input_audio_transcription.completed", item_id: item, transcript }),
    /** She says something `ms` long. Still being written until the end is called. */
    speaks(ms: number, sound = Buffer.alloc(ms * 48)) {
      const id = `r${++replies}`;
      up.say({ type: "response.created", response: { id } });
      up.say({ type: "response.output_audio.delta", response_id: id, item_id: `said-${id}`, content_index: 0, delta: b64(sound) });
      return () => up.say({ type: "response.done", response: { id, status: "completed" } });
    },
    /** What the bridge told the provider, and the caller's side, during this. */
    during(what: () => void) {
      const a = up.got.length, b = me.got.length;
      what();
      return { asked: up.since(a).filter(x => x !== "input_audio_buffer.append"), stopped: me.since(b).includes("barge_in"), seen: me.got.slice(b) };
    },
  };
  k.hear(quiet(600));
  return k;
}

test("the ear tells a voice near by from a bang, a dish, a quiet room and somebody across it", () => {
  const ear = makeEar(), of = (s: Buffer, near = false) => { const m = ear.mark(); ear.take(s); return ear.voice(m, near); };
  assert.equal(of(quiet(1_000)), 0);
  const voice = of(talk(1_000));
  assert.ok(voice > 850, String(voice));
  ear.known(ear.mark(1_000));
  for (const [what, s] of [["bang", bang(400)], ["dish", clink(500)], ["room", quiet(500)]] as const) {
    ear.take(quiet(300));
    assert.ok(of(s) <= 60, `${what}: ${of(s)}`);
  }
  ear.take(quiet(300));
  const far = ear.mark();
  ear.take(talk(1_000, -32));
  assert.ok(ear.voice(far) > 800, "heard");
  assert.ok(ear.voice(far, true) <= 40, "and not the caller");
  ear.take(quiet(300));
  assert.equal(of(hum(1_000)), 0, "nobody holds one note like that");
  // Sound comes in pieces of any size, cut anywhere.
  const whole = makeEar(), cut = makeEar(), s = Buffer.concat([quiet(300), talk(500)]);
  whole.take(s);
  for (let at = 0; at < s.length; at += 1_111) cut.take(s.subarray(at, at + 1_111));
  assert.equal(cut.voice(0), whole.voice(0));
});

test("words made of nothing are not words, and 'mm-hmm' is only listening", () => {
  for (const w of ["", " ", ".", "[Music]", "(coughs)", "Thank you.", "Thanks for watching!", "Bye.", "you", "Hmm."]) assert.equal(saidWords(w, 60), false, w);
  for (const w of ["Stop.", "No.", "Wait", "What's open?"]) assert.equal(saidWords(w, 60), true, w);
  assert.equal(saidWords("Thank you.", 500), true, "said out loud, it is said");
  for (const w of ["Mm-hmm.", "Uh-huh", "Yeah.", "Yeah, yeah.", "Okay, cool.", "Right.", "Mhm", "Hmm", "Haha"]) assert.equal(isMurmur(w), true, w);
  for (const w of ["No.", "Stop.", "Yeah, but not today", "Okay stop", "Wait", "Why?", ""]) assert.equal(isMurmur(w), false, w);
});

test("from across the room, only the agent's name is for her, or a hello while it is quiet", () => {
  for (const w of ["Fern, what time is it?", "Hey Fern", "Fern stop"]) assert.ok(callsFor(w, "Fern", false), w);
  for (const w of ["Hello?", "Are you there?", "Hey, can you hear me?"]) assert.deepEqual([callsFor(w, "Fern", true), callsFor(w, "Fern", false)], [true, false], w);
  for (const w of ["Hi.", "And now the weather.", "Ferns need shade.", "You said hello to him."]) assert.ok(!callsFor(w, "Fern", true), w);
});

test("a question is answered the moment it ends, once", t => {
  const k = call(t);
  let item = "";
  const d = k.during(() => { item = k.sound(talk(1_200), quiet(500)); });
  assert.deepEqual(d.asked, ["response.create"]);
  assert.equal(k.during(() => k.words(item, "What's open today?")).asked.length, 0);
  assert.ok(k.me.got.some(e => e.type === "transcript" && e.text === "What's open today?"));
});

test("a whispered first question is heard, a noise that sounds like a word is not", t => {
  const k = call(t);
  assert.deepEqual(k.during(() => k.words(k.sound(bang(300)), "Hi.")).asked, ["conversation.item.delete"]);
  assert.deepEqual(k.during(() => k.words(k.sound(quiet(900)), "What's on for tomorrow?")).asked, ["response.create"]);
});

test("a cough, a door and a dish don't stop her, and get no answer", t => {
  const k = call(t);
  k.speaks(8_000)();
  for (const noise of [bang(300), clink(500), quiet(400)]) {
    k.pass(1_000);
    let item = "";
    const d = k.during(() => { item = k.sound(noise, quiet(500)); });
    assert.deepEqual([d.stopped, d.asked, d.seen.filter(e => e.type === "state")], [false, [], []]);
    const after = k.during(() => k.words(item, "Thank you."));
    assert.deepEqual([after.stopped, after.asked], [false, ["conversation.item.delete"]], "and it is taken out of the conversation");
    assert.ok(!after.seen.some(e => e.type === "transcript"), "nor shown");
  }
  // The same while she listens: she goes on listening.
  k.pass(8_000);
  const item = k.sound(bang(300), quiet(500));
  const d = k.during(() => k.words(item, "Bye."));
  assert.deepEqual([d.asked, d.seen], [["conversation.item.delete"], []]);
});

test("noise whose words never come is let go of; the call isn't left thinking", t => {
  const k = call(t);
  const d = k.during(() => { k.sound(bang(300)); k.pass(3_000); });
  assert.deepEqual([d.asked, d.seen.map(e => e.state ?? e.type)], [["conversation.item.delete"], ["listening", "usage_tick", "usage_tick", "usage_tick"]]);
  k.up.say({ type: "error", error: { event_id: k.up.got.at(-1).event_id, code: "item_not_found" } });
  assert.ok(!k.me.got.some(e => e.type === "error"), "tidying up is not the caller's business");
  assert.deepEqual(k.during(() => { k.sound(talk(400)); k.pass(3_000); }).asked, ["response.create"], "a voice without words still gets one");
});

test("the caller's voice stops her in about half a second, even mid-word, and is answered", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.speaks(10_000);
  k.pass(2_000);
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "over" });
  assert.equal(k.during(() => k.hear(talk(300))).stopped, false);
  const d = k.during(() => k.hear(talk(200)));
  assert.deepEqual([d.stopped, d.asked, d.seen.at(-1)], [true, ["response.cancel", "conversation.item.truncate"], { type: "state", state: "listening" }]);
  const { event_id: _id, ...told } = k.up.got.findLast(e => e.type === "conversation.item.truncate");
  assert.deepEqual(told, { type: "conversation.item.truncate", item_id: "said-r1", content_index: 0, audio_end_ms: 2_000 }, "she knows how far she got");
  k.hear(talk(800));
  k.up.say({ type: "response.done", response: { id: "r1", status: "cancelled" } });
  assert.deepEqual(k.during(() => k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: "over" })).asked, [], "a long 'mm-hmm' is told from this by its words");
  assert.deepEqual(k.during(() => k.words("over", "No, the other one.")).asked, ["response.create"]);
  k.speaks(10_000)();
  k.pass(2_000);
  assert.deepEqual(k.during(() => k.sound(talk(2_500))).asked, ["conversation.item.truncate", "response.create"], "and nobody says 'mm-hmm' for that long");
});

test("a short 'stop' does it by its words; 'mm-hmm' and somebody across the room don't", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.speaks(20_000)();
  k.pass(1_000);
  let item = k.sound(talk(260), quiet(300));
  let d = k.during(() => k.words(item, "Mm-hmm."));
  assert.deepEqual([d.stopped, d.asked], [false, []], "she goes on");
  item = k.sound(talk(1_500, -34), quiet(300));
  d = k.during(() => k.words(item, "Turn that down please."));
  assert.deepEqual([d.stopped, d.asked], [false, ["conversation.item.delete"]]);
  item = k.sound(talk(260), quiet(300));
  d = k.during(() => k.words(item, "Stop."));
  assert.deepEqual([d.stopped, d.asked], [true, ["conversation.item.truncate", "response.create"]]);
});

test("'yeah' at the end of her question is the answer to it", t => {
  const k = call(t);
  k.speaks(3_000)();
  k.pass(2_200);
  const item = k.sound(talk(260), quiet(300));
  assert.deepEqual(k.during(() => k.words(item, "Yeah.")).asked, ["conversation.item.truncate", "response.create"]);
});

test("a TV across the room is let go of however often; 'hello?' from there is the caller, who walked away", t => {
  const k = call(t);
  k.words(k.sound(talk(1_200)), "What's on today?");
  k.speaks(500)();
  k.pass(3_000);
  for (const line of ["And now the weather.", "Turn left at the light.", "Call now and save."]) {
    const item = k.sound(talk(1_000, -34), quiet(300));
    const d = k.during(() => k.words(item, line));
    assert.deepEqual([d.asked, d.seen], [["conversation.item.delete"], []]);
    k.pass(2_000);
  }
  for (let i = 0; i < 2; i++) assert.deepEqual(k.during(() => k.words(k.sound(bang(300)), "Hi.")).asked, ["conversation.item.delete"]);
  const item = k.sound(talk(800, -34), quiet(300));
  assert.deepEqual(k.during(() => k.words(item, "Hello? Are you there?")).asked, ["response.create"]);
  k.speaks(500)();
  k.pass(3_000);
  assert.deepEqual(k.during(() => k.sound(talk(1_000, -34), quiet(300))).asked, ["response.create"], "and she keeps hearing them there");
});

test("her own voice coming back through the microphone is never the caller, however often", t => {
  const k = call(t);
  k.sound(talk(1_200));
  for (let i = 0; i < 3; i++) {
    k.speaks(2_000)();
    k.pass(1_500);
    k.up.say({ type: "input_audio_buffer.speech_started", item_id: `echo${i}` });
    k.hear(talk(500, -30));
    k.pass(1_000);
    k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: `echo${i}` });
    const d = k.during(() => k.words(`echo${i}`, "Two things are waiting on you."));
    assert.deepEqual([d.asked, d.stopped, d.seen.length], [["conversation.item.delete"], false, 0]);
  }
});

test("her own voice at full strength, or a hum that goes on, doesn't stop her either", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.pass(1_000);
  const hers = talk(6_000, -14, 205);
  k.speaks(6_000, hers)();
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "echo" });
  const d = k.during(() => { for (let at = 0; at < 5_000; at += 100) { k.pass(100); k.hear(at < 300 ? quiet(100) : softer(hers.subarray((at - 300) * 48, (at - 200) * 48), 4)); } });
  assert.deepEqual([d.stopped, d.asked], [false, []]);
  k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: "echo" });
  k.pass(3_000);
  k.speaks(6_000)();
  k.pass(500);
  const item = k.sound(hum(2_000));
  const after = k.during(() => k.words(item, ""));
  assert.deepEqual([after.stopped, after.asked], [false, ["conversation.item.delete"]]);
  k.pass(8_000);
  assert.deepEqual(k.during(() => k.sound(hum(2_000))).asked, [], "nor gets an answer when she is quiet");
});

test("a sound that stopped her before she said a word doesn't lose the question; one in the middle, and she goes on", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.up.say({ type: "response.created", response: { id: "r0" } });
  const child = (id: string) => {
    k.up.say({ type: "input_audio_buffer.speech_started", item_id: id });
    assert.equal(k.during(() => k.hear(talk(500))).stopped, true);
    k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: id });
  };
  child("a");
  k.up.say({ type: "response.done", response: { id: "r0", status: "cancelled" } });
  assert.deepEqual(k.during(() => k.words("a", "")).asked, ["conversation.item.delete", "response.create"]);
  k.speaks(9_000)();
  for (const [i, words] of ["", "Mm-hmm.", ""].entries()) {
    k.pass(1_000);
    child(`b${i}`);
    const d = k.during(() => k.words(`b${i}`, words));
    const gone = words ? [] : ["conversation.item.delete"];
    if (i === 2) assert.deepEqual(d.asked, gone, "twice in a row, and then she waits");
    else {
      assert.deepEqual(d.asked, [...gone, "conversation.item.create", "response.create"]);
      assert.match(k.up.got.at(-2).item.content[0].text, /^\[From Baselyn, not Sam\] That was only a sound.* Go on from where you were cut off/);
      k.speaks(9_000)();
    }
  }
});

test("two short pieces said together are answered together, in order, whichever is written down first", t => {
  const k = call(t);
  const first = k.sound(talk(400), quiet(300));
  assert.deepEqual(k.during(() => k.sound(talk(1_000), quiet(300))).asked, ["response.create"]);
  const d = k.during(() => k.words(first, "My package,"));
  assert.deepEqual([d.asked, d.stopped, d.seen.at(-1).text], [[], false, "My package,"]);
});

test("a change to Hold to Talk in the middle of a remark: nothing late of it touches the next reply", t => {
  const k = call(t);
  const item = k.sound(talk(400), quiet(300));
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "x" });
  k.me.say({ type: "mode", pushToTalk: true });
  const set = k.up.got.at(-1).session;
  assert.deepEqual(set.audio.input, { turn_detection: null, noise_reduction: null });
  assert.ok(!/a TV or a child/.test(set.instructions), "holding the button is enough");
  const late = k.during(() => {
    k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: "x" });
    k.up.say({ type: "input_audio_buffer.committed", item_id: "x" });
    k.words("x", "and also the");
  });
  assert.deepEqual([late.seen, late.asked], [[], ["conversation.item.delete"]], "the call isn't left thinking, and half a sentence isn't shown");
  k.hear(talk(500));
  k.me.say({ type: "commit" });
  const d = k.during(() => { k.words(item, "Wait a second."); k.pass(3_000); });
  assert.deepEqual([d.asked, d.stopped], [[], false]);
  k.me.say({ type: "mode", pushToTalk: false });
  assert.deepEqual(k.up.got.at(-1).session.audio.input.noise_reduction, { type: "far_field" });
});

test("a turn is known by any of its names, and only by its own", t => {
  const k = call(t);
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "a" });
  k.hear(talk(260));
  k.up.say({ type: "input_audio_buffer.speech_stopped" });
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "b" });
  k.hear(talk(500));
  assert.deepEqual(k.during(() => k.up.say({ type: "input_audio_buffer.committed", item_id: "a" })).asked, [], "a late one doesn't end the next");
  k.hear(talk(700));
  assert.deepEqual(k.during(() => k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: "b" })).asked, ["response.create"]);
  k.speaks(300)();
  k.pass(3_000);
  k.up.say({ type: "input_audio_buffer.speech_started" });
  k.hear(talk(260));
  k.up.say({ type: "input_audio_buffer.speech_stopped" });
  k.up.say({ type: "input_audio_buffer.committed", item_id: "c" });
  assert.deepEqual(k.during(() => k.words("c", "Stop.")).asked, ["response.create"]);
});

test("a phone muted while a question waits, or in the middle of one, still gets its answer", t => {
  const k = call(t);
  const item = k.sound(talk(400), quiet(300));
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "b" });
  k.hear(talk(400));
  assert.deepEqual(k.during(() => k.words(item, "What's next?")).asked, [], "they are talking again");
  assert.deepEqual(k.during(() => k.pass(4_000)).asked, ["input_audio_buffer.commit"], "one reply for both: it waits for the second");
  k.up.say({ type: "input_audio_buffer.committed", item_id: "b" });
  assert.deepEqual(k.during(() => k.words("b", "And after that?")).asked, ["response.create"]);
  k.speaks(300)();
  k.pass(3_000);
  const third = k.sound(talk(400), quiet(300));
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "c" });
  k.hear(talk(400));
  k.words(third, "What else?");
  k.pass(3_000);
  assert.equal(k.up.got.at(-1).type, "input_audio_buffer.commit");
  assert.deepEqual(k.during(() => k.up.say({ type: "error", error: { event_id: k.up.got.at(-1).event_id, code: "input_audio_buffer_commit_empty" } })).asked, ["response.create"], "there was no second after all");
  k.speaks(300)();
  k.pass(3_000);
  const other = k.sound(talk(400), quiet(300));
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "d" });
  k.hear(talk(400));
  assert.deepEqual(k.during(() => k.words(other, "And tomorrow?")).asked, []);
  assert.deepEqual(k.during(() => k.me.say({ type: "clear" })).asked, ["input_audio_buffer.clear", "response.create"]);
});

test("a question with a TV on behind it is answered, though the provider never hears the end of it", t => {
  const k = call(t);
  k.words(k.sound(talk(1_200)), "Hey Fern.");
  k.speaks(500)();
  k.pass(3_000);
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "q" });
  k.hear(talk(1_500));
  const wait = () => { for (let i = 0; i < 50; i++) { k.hear(talk(100, -34)); k.pass(100); } };
  assert.deepEqual(k.during(wait).asked, ["input_audio_buffer.commit"], "once");
  assert.deepEqual(k.during(() => k.up.say({ type: "input_audio_buffer.committed", item_id: "q" })).asked, ["response.create"]);
  k.speaks(9_000)();
  k.pass(500);
  assert.equal(k.during(() => { for (let i = 0; i < 10; i++) { k.hear(talk(100)); k.pass(100); } }).stopped, true, "and she still hears them talk over her");
});

test("a reply that can't begin yet, or never does, is asked for again; the call never stays on thinking", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.speaks(8_000);
  k.pass(1_000);
  k.sound(talk(1_200));
  k.pass(2_500);
  assert.equal(k.up.got.at(-1).type, "response.create", "the old one took too long to end");
  k.up.say({ type: "error", error: { code: "conversation_already_has_active_response" } });
  assert.ok(!k.me.got.some(e => e.type === "error"));
  assert.deepEqual(k.during(() => k.up.say({ type: "response.done", response: { id: "r1", status: "cancelled" } })).asked, ["response.create"]);
  const d = k.during(() => { for (let i = 0; i < 24; i++) { k.me.say({ type: "pong" }); k.pass(1_000); } });
  assert.deepEqual(d.asked, ["response.create"], "once more");
  assert.equal(d.seen.findLast(e => e.type === "state").state, "listening");
});

test("with interruptions off she finishes first, then answers", t => {
  const k = call(t, { bargeIn: false });
  const done = k.speaks(3_000);
  const d = k.during(() => k.words(k.sound(talk(1_200)), "And on Friday?"));
  assert.deepEqual([d.stopped, d.asked], [false, []]);
  assert.deepEqual(k.during(done).asked, ["response.create"]);
});

test("words that can't be written down the new way are written the older way from then on, and the call goes on", t => {
  const warned = t.mock.method(console, "warn", () => {});
  const k = call(t);
  const item = k.sound(talk(500));
  const d = k.during(() => k.up.say({ type: "conversation.item.input_audio_transcription.failed", item_id: item, error: { code: "model_not_found" } }));
  assert.deepEqual(d.asked, ["session.update", "response.create"]);
  assert.deepEqual(k.up.got.at(-2).session, { type: "realtime", audio: { input: { transcription: { model: "whisper-1" } } } });
  const again = k.sound(talk(500));
  assert.ok(!k.during(() => k.up.say({ type: "conversation.item.input_audio_transcription.failed", item_id: again })).asked.includes("session.update"));
  assert.equal(warned.mock.callCount(), 1);
});

test("a refused setup falls back to the provider's own turns", t => {
  t.mock.method(console, "warn", () => {});
  const k = call(t, { provider: "xai", xaiApiKey: "made-up-test-key" });
  k.speaks(3_000);
  const d = k.during(() => k.up.say({ type: "input_audio_buffer.speech_started", item_id: "a" }));
  assert.equal(d.stopped, true, "xAI settles its own turns, as before");
});

test("a TV that goes on after the caller, or began before them, is not learned as the caller", t => {
  const tv = () => talk(1_200, -28, 190), k = call(t);
  k.words(k.sound(talk(1_200)), "What's on today?");
  k.speaks(500)();
  k.pass(3_000);
  assert.deepEqual(k.during(() => k.words(k.sound(tv(), quiet(300)), "And now the weather.")).asked, ["conversation.item.delete"]);
  // Two words of theirs, and the TV talks on in the same breath.
  k.words(k.sound(talk(400), talk(2_200, -28, 190)), "What's next, and now the weather.");
  k.speaks(500)();
  k.pass(3_000);
  assert.deepEqual(k.during(() => k.words(k.sound(tv(), quiet(300)), "And now the weather.")).asked, ["conversation.item.delete"], "still not them");
  // The TV spoke first: once the caller has, a time or two, it is the TV again. (Not sooner: a loud laugh would shut them out.)
  const ear = makeEar(), hear = (s: Buffer) => { const m = ear.mark(); ear.take(s); return m; };
  hear(quiet(600));
  ear.known(hear(tv()));
  hear(quiet(300));
  for (let i = 0; i < 2; i++) { ear.known(hear(talk(1_000))); hear(quiet(300)); }
  assert.ok(ear.voice(hear(tv()), true) <= 60, String(ear.usual));
  // One shout doesn't shut out the voice they have the rest of the time.
  const other = makeEar(), listen = (s: Buffer) => { const m = other.mark(); other.take(s); return m; };
  listen(quiet(600));
  other.known(listen(talk(1_000, -20)));
  other.known(listen(talk(1_000, -10)));
  listen(quiet(300));
  assert.ok(other.voice(listen(talk(1_000, -20)), true) >= 700, String(other.usual));
});

test("an 'mm-hmm' while she looks something up doesn't lose the answer, whenever that comes", async t => {
  const ends: (() => void)[] = [], flush = async () => { for (let i = 0; i < 6; i++) await new Promise<void>(r => setImmediate(r)); };
  const k = call(t, {}, { get_projects_summary: () => new Promise(r => ends.push(() => r({ count: 2 }))) });
  const look = () => {
    k.sound(talk(1_200));
    const id = `look${ends.length}`;
    k.up.say({ type: "response.created", response: { id } });
    k.up.say({ type: "response.output_audio.delta", response_id: id, item_id: `said-${id}`, content_index: 0, delta: b64(Buffer.alloc(500 * 48)) });
    k.up.say({ type: "response.function_call_arguments.done", response_id: id, call_id: `c-${id}`, name: "get_projects_summary", arguments: "{}" });
    k.up.say({ type: "response.done", response: { id, status: "completed" } });
    k.pass(1_500);
  };
  const replies = () => k.up.got.filter(e => e.type === "response.create").length;
  for (const during of [false, true]) {
    look();
    await flush();
    const item = k.sound(talk(500), quiet(300)), before = replies();
    if (during) { ends.at(-1)!(); await flush(); }
    k.words(item, "Mm-hmm.");
    assert.equal(k.me.got.findLast(e => e.type === "state").state, "thinking");
    if (!during) { ends.at(-1)!(); await flush(); }
    assert.equal(replies(), before + 1, during ? "it came while the sound was being settled" : "it came later");
    k.speaks(500)();
    k.pass(3_000);
    assert.equal(replies(), before + 1, "and is told once");
  }
  // What they really say takes its place.
  look();
  await flush();
  const before = replies();
  k.words(k.sound(talk(500), quiet(300)), "Never mind.");
  ends.at(-1)!();
  await flush();
  assert.equal(replies(), before + 1);
});

test("a reply that begins and then says nothing is asked for once more, and then the call listens", t => {
  const k = call(t);
  const wait = (s: number) => k.during(() => { for (let i = 0; i < s; i++) { k.me.say({ type: "pong" }); k.pass(1_000); } });
  k.sound(talk(1_200));
  k.up.say({ type: "response.created", response: { id: "a" } });
  assert.deepEqual(wait(11).asked, ["response.cancel"]);
  assert.deepEqual(k.during(() => k.up.say({ type: "response.done", response: { id: "a", status: "cancelled" } })).asked, ["response.create"]);
  k.up.say({ type: "response.created", response: { id: "b" } });
  const d = wait(25);
  assert.deepEqual([d.asked, d.seen.findLast(e => e.type === "state").state], [["response.cancel"], "listening"]);
  // The next thing they say is a new question, with its own second try.
  k.sound(talk(1_200));
  k.up.say({ type: "response.created", response: { id: "c" } });
  assert.deepEqual(wait(14).asked, ["response.cancel", "response.create"]);
});

test("a provider that keeps saying another reply is on is not asked for ever", t => {
  const k = call(t);
  k.sound(talk(1_200));
  let refused = 0;
  const d = k.during(() => {
    for (let i = 0; i < 24; i++) {
      for (; refused < k.up.got.filter(e => e.type === "response.create").length; refused++) k.up.say({ type: "error", error: { code: "conversation_already_has_active_response" } });
      k.me.say({ type: "pong" });
      k.pass(1_000);
    }
  });
  assert.deepEqual(d.asked, ["response.create", "response.cancel", "response.create"]);
  assert.equal(d.seen.findLast(e => e.type === "state").state, "listening");
  assert.deepEqual(k.during(() => k.sound(talk(1_200))).asked, ["response.create"], "and the next question is asked");
});

test("a long 'mm-hmm' over a long answer: she goes on from there", t => {
  const k = call(t);
  k.sound(talk(1_200));
  k.speaks(8_000)();
  k.pass(1_000);
  let item = "";
  const d = k.during(() => { item = k.sound(talk(1_100), quiet(300)); });
  assert.deepEqual([d.stopped, d.asked], [true, ["conversation.item.truncate"]]);
  assert.deepEqual(k.during(() => k.words(item, "Mm-hmm.")).asked, ["conversation.item.create", "response.create"]);
  assert.match(k.up.got.at(-2).item.content[0].text, /Go on from where you were cut off/);
});

test("her own name in her own voice, back through the microphone, is not the caller calling her", t => {
  const k = call(t), hers = talk(4_000, -14, 205);
  k.sound(talk(1_200));
  k.pass(1_000);
  k.speaks(4_000, hers)();
  k.up.say({ type: "input_audio_buffer.speech_started", item_id: "echo" });
  for (let at = 0; at < 2_000; at += 100) { k.pass(100); k.hear(at < 300 ? quiet(100) : softer(hers.subarray((at - 300) * 48, (at - 200) * 48), 4)); }
  k.up.say({ type: "input_audio_buffer.speech_stopped", item_id: "echo" });
  const d = k.during(() => k.words("echo", "I'm Fern, and I run"));
  assert.deepEqual([d.stopped, d.asked], [false, ["conversation.item.delete"]]);
  // A piece too short to tell by its sound is told by her own words.
  k.up.say({ type: "response.created", response: { id: "n" } });
  k.up.say({ type: "response.output_audio.delta", response_id: "n", item_id: "said-n", content_index: 0, delta: b64(Buffer.alloc(4_000 * 48)) });
  k.up.say({ type: "response.output_audio_transcript.delta", response_id: "n", delta: "Hi, I'm Fern. What do you need?" });
  assert.deepEqual(k.during(() => k.words(k.sound(talk(300, -30)), "I'm Fern.")).asked, ["conversation.item.delete"]);
  assert.equal(k.during(() => k.words(k.sound(talk(700, -30)), "Fern, wait.")).stopped, true, "the caller, from across the room");
});
