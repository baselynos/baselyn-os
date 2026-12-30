// Voice mode's xAI voices, the parts that don't need a running OS: the time limits against the phone line's relay
// (bw-app home/src/os.ts: a `speak` is cancelled at 65 s, a `voices.use` at 5 s) and the MP3 check.
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, useSandbox, type Box } from "./helpers.ts";

let box: Box;
let X: typeof import("../server/speech-xai.ts");
before(async () => {
  box = await sandbox();
  useSandbox(box);
  delete process.env.BWOS_SPEECH_XAI_MS;
  X = await import("../server/speech-xai.ts");
});

// the phone line's relay (bw-app home/src/os.ts methodTimeout): speak 65 s, voices.use 5 s (the default)
const RELAY_SPEAK_MS = 65_000, RELAY_PICK_MS = 5_000;
// the home voice's share of a piece: what's left must still be a fair wait for the local service to read 2,000 characters
const HOME_NEEDS_MS = 40_000;

test("an xAI piece's time limit is 6 s + 10 ms a character, 25 s at most: the home voice still has 40 s inside the relay's 65", () => {
  const { limitMs } = X._forTests;
  assert.equal(limitMs(26), 6_260);
  assert.equal(limitMs(240), 8_400);
  assert.equal(limitMs(1_900), 25_000);
  assert.equal(limitMs(2_000), 25_000, "the longest piece the OS takes");
  assert.ok(limitMs(2_000) + HOME_NEEDS_MS <= RELAY_SPEAK_MS);
});

test("a pick waits at most 3 s for xAI's list, inside the relay's 5 s for voices.use", () => {
  assert.equal(X._forTests.PICK_WAIT, 3_000);
  assert.ok(X._forTests.PICK_WAIT < RELAY_PICK_MS);
  assert.equal(X._forTests.HELPERS, 4);
});

test("only MP3 counts as audio: an ID3 tag or an MPEG frame sync, and big enough", () => {
  const pad = (head: number[], n = 512) => Buffer.concat([Buffer.from(head), Buffer.alloc(n - head.length, 7)]);
  const id3 = (size: number, after: number[], n = 512) => Buffer.concat([Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, size]), Buffer.alloc(size, 0), pad(after, n)]);
  assert.equal(X.isMp3(id3(40, [0xff, 0xf3, 0x44, 0xc4])), true, "an ID3 tag, then audio");
  assert.equal(X.isMp3(pad([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 40])), false, "an ID3 tag with no audio after it");
  assert.equal(X.isMp3(id3(40, [0xff, 0xf3, 0x44, 0xc4], 100)), false, "an ID3 tag, then too little to be a piece");
  assert.equal(X.isMp3(pad([0xff, 0xf3, 0x44, 0xc4])), true, "MPEG-2 layer III");
  assert.equal(X.isMp3(pad([0xff, 0xfb, 0x90, 0x64])), true, "MPEG-1 layer III");
  assert.equal(X.isMp3(Buffer.alloc(0)), false, "empty");
  assert.equal(X.isMp3(pad([0xff, 0xf3, 0x44, 0xc4], 100)), false, "too small to be a piece");
  assert.equal(X.isMp3(Buffer.from(JSON.stringify({ error: "rate limited", detail: "x".repeat(600) }))), false, "JSON");
  assert.equal(X.isMp3(pad([0x3c, 0x68, 0x74, 0x6d])), false, "an HTML page");
  assert.equal(X.isMp3(pad([0xff, 0xf1, 0x50, 0x80])), false, "ADTS AAC (layer bits 00)");
  assert.equal(X.isMp3(pad([0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70])), false, "MP4");
});
