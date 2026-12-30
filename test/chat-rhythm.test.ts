// How a chat with a person is paced (src/lib/chat-rhythm.ts): when the time is said, which message says how far it got, big emoji.
import { test } from "node:test";
import assert from "node:assert/strict";
import { needsTimeBreak, newestSent, onlyEmoji, timeBreak, TIME_BREAK_MS } from "../src/lib/chat-rhythm.ts";

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

test("the time is said first, after a silence, and on a new day", () => {
  const noon = at(2026, 12, 2);
  assert.equal(needsTimeBreak(undefined, noon), true);
  assert.equal(needsTimeBreak(noon, noon + TIME_BREAK_MS - 1), false);
  assert.equal(needsTimeBreak(noon, noon + TIME_BREAK_MS), true);
  assert.equal(needsTimeBreak(at(2026, 12, 2, 23, 59), at(2026, 12, 3, 0, 1)), true);
});

test("the day in words, then the time", () => {
  const now = at(2026, 12, 2, 18); // a Wednesday
  assert.deepEqual(timeBreak(at(2026, 12, 2, 13, 55), true, now), { day: "Today", time: "1:55 PM" });
  assert.equal(timeBreak(at(2026, 12, 1, 16, 10), true, now).day, "Yesterday");
  assert.equal(timeBreak(at(2026, 11, 29, 16, 10), true, now).day, "Sunday");
  assert.equal(timeBreak(at(2026, 11, 21, 16, 10), true, now).day, "Sat, Nov 21");
  assert.match(timeBreak(at(2025, 11, 21, 16, 10), true, now).day, /Nov 21, 2025$/);
  assert.equal(timeBreak(at(2026, 12, 2, 13, 55), false, now).time, "13:55");
});

test("only the newest message you sent, and not one taken back, says how far it got", () => {
  const item = (id: string, dir: "in" | "out", removed = false) => ({ id, dir, removed }) as never;
  assert.equal(newestSent([item("a", "out"), item("b", "in"), item("c", "out"), item("d", "in")]), "c");
  assert.equal(newestSent([item("a", "out"), item("b", "out", true)]), "a");
  assert.equal(newestSent([item("a", "in")]), null);
});

test("one to three emoji and nothing else are shown big", () => {
  for (const yes of ["👍", "❤️", "👍🏽", "👨‍👩‍👧", "🎉🎉🎉", " 😂 😂 "]) assert.equal(onlyEmoji(yes), true, yes);
  for (const no of ["", "ok 👍", "🎉🎉🎉🎉", "123", "#"]) assert.equal(onlyEmoji(no), false, no);
});
