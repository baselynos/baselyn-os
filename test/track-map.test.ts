// Stable or Nightly on screen (src/lib/track-map.ts): the words under Update track and where the map's pins go.
import assert from "node:assert/strict";
import { test } from "node:test";
import { trackPicture, trackWords, type TrackFacts, type TrackId } from "../src/lib/track-map.ts";

const facts = (track: TrackId, stable: number, nightly: number, ahead: number, more: Partial<TrackFacts> = {}): TrackFacts => ({
  mode: "pull", track, nightlyAhead: ahead, currentDate: "2026-12-30T12:00:00Z",
  tracks: [{ id: "stable", date: "2026-12-30T12:00:00Z", waiting: stable }, { id: "nightly", date: "2026-12-31T12:00:00Z", waiting: nightly }], ...more,
});

test("the words say what you follow, whether you have it, and where the other track is", () => {
  assert.equal(trackWords(facts("stable", 0, 3, 3)), "You’re on the newest Stable. Nightly is 3 updates ahead of it.");
  assert.equal(trackWords(facts("stable", 0, 0, 0)), "You’re on the newest Stable. Nightly has nothing newer right now.");
  assert.equal(trackWords(facts("stable", 1, 2, 1)), "You follow Stable, and 1 update is ready for you. Nightly is 1 update ahead of it.");
  assert.equal(trackWords(facts("nightly", 0, 0, 3)), "You’re on the newest Nightly. Stable is 3 updates behind it.");
  assert.equal(trackWords(facts("nightly", 0, 0, 0)), "You’re on the newest Nightly. Stable has the same updates right now.");
});

test("picking a track isn't being on it: the words and the pin both say so", () => {
  // switched to Nightly, not updated yet
  assert.equal(trackWords(facts("nightly", 0, 3, 3)), "You follow Nightly, and 3 updates are ready for you. Stable is 3 updates behind it.");
  const waiting = trackPicture(facts("nightly", 0, 3, 3))!;
  assert.equal(waiting.youLane, "nightly");
  assert.ok(waiting.youAt < waiting.nightlyAt, "the pin is short of the newest Nightly");
  assert.equal(waiting.youAt, waiting.stableAt);
  // went back to Stable after running Nightly
  for (const f of [facts("stable", 0, 0, 3), facts("stable", 0, 1, 3)]) {
    assert.equal(trackWords(f), "You follow Stable, and your OS is already newer than it. It stays as it is until Stable catches up.");
    const ahead = trackPicture(f)!;
    assert.equal(ahead.youLane, "nightly", "Stable hasn't reached this version, so the pin isn't on its line");
    assert.ok(ahead.youAt > ahead.stableAt);
  }
});

test("the pins sit oldest to newest, one stop per different version", () => {
  const order = (f: TrackFacts) => trackPicture(f)!.stops.map((s) => [s.you && "you", s.stable && "stable", s.nightly && "nightly"].filter(Boolean).join("+"));
  assert.deepEqual(order(facts("stable", 0, 0, 0)), ["you+stable+nightly"]);
  assert.deepEqual(order(facts("stable", 0, 3, 3)), ["you+stable", "nightly"]);
  assert.deepEqual(order(facts("stable", 2, 5, 3)), ["you", "stable", "nightly"]);
  assert.deepEqual(order(facts("stable", 2, 2, 0)), ["you", "stable+nightly"]);
  assert.deepEqual(order(facts("nightly", 0, 0, 3)), ["stable", "you+nightly"]);
  assert.deepEqual(order(facts("stable", 0, 1, 3)), ["stable", "you", "nightly"]);
  assert.equal(trackPicture(facts("stable", 2, 5, 3))!.youLane, "stable");
  for (const f of [facts("stable", 0, 0, 0), facts("stable", 2, 5, 3), facts("nightly", 0, 0, 3)]) {
    const at = trackPicture(f)!.stops.map((s) => s.at);
    assert.deepEqual(at, [...at].sort((a, b) => a - b));
    assert.equal(at.at(-1), 84, "the newest is always at the same end");
  }
});

test("no map where there's nothing to compare", () => {
  assert.equal(trackPicture(facts("stable", 0, 0, 0, { mode: "managed" })), null);
  assert.equal(trackPicture(facts("stable", 0, 0, 0, { tracks: [] })), null, "a source with one track");
  assert.equal(trackPicture(facts("stable", 0, 0, 0, { tracks: undefined })), null, "an older server");
  assert.equal(trackWords(facts("nightly", 0, 0, 0, { tracks: undefined })), "You follow Nightly.");
  assert.equal(trackWords(facts("stable", 0, 0, 0, { mode: "managed" })), "");
});
