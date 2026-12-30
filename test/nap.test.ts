// A wait that ends early when its signal stops (server/nap.ts; Messages' carry loop waits thousands of times on one
// link's signal): it lets go of its listener whichever way it ends, so nothing piles up. Messages' fix list, G2.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { nap } from "../server/nap.ts";

test("a wait leaves nothing listening on its signal, ended by its time or by the signal", async () => {
  const stop = new AbortController();
  for (let i = 0; i < 25; i++) await nap(1, stop.signal);
  assert.equal(getEventListeners(stop.signal, "abort").length, 0, "every wait that ran out let go");
  const t0 = Date.now(), long = nap(60_000, stop.signal);
  assert.equal(getEventListeners(stop.signal, "abort").length, 1, "(one wait listening)");
  stop.abort();
  await long;
  assert.ok(Date.now() - t0 < 1_000, "the signal ends it at once");
  assert.equal(getEventListeners(stop.signal, "abort").length, 0);
  const t1 = Date.now();
  await nap(60_000, stop.signal);
  assert.ok(Date.now() - t1 < 100, "a stopped signal waits not at all");
});
