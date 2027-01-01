// How a message goes out while the agent is busy (src/lib/send-mode.ts). The box itself: composer-send-pick-browser.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canGoOut, keepSendMode, savedSendMode, SEND_MODE_KEY, SEND_MODES } from "../src/lib/send-mode.ts";

const kept = new Map<string, string>();
const storage = (broken = false) => Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (k: string) => { if (broken) throw new Error("denied"); return kept.get(k) ?? null; },
  setItem: (k: string, v: string) => { if (broken) throw new Error("denied"); kept.set(k, v); },
} });

test("the way picked comes back; anything this page doesn't know is the first one", () => {
  storage();
  for (const first of SEND_MODES) { kept.clear(); assert.equal(savedSendMode(first), first); }
  for (const mode of SEND_MODES) { keepSendMode(mode); assert.equal(kept.get(SEND_MODE_KEY), mode); assert.equal(savedSendMode("queue"), mode); }
  for (const odd of ["", "Queue", "toString", "__proto__", "later"]) { kept.set(SEND_MODE_KEY, odd); assert.equal(savedSendMode("queue"), "queue", odd); }
});

test("a browser that keeps nothing still has a chat box", () => {
  storage(true);
  keepSendMode("steer");
  assert.equal(savedSendMode("queue"), "queue");
});

test("a reply this page isn't following yet can only be waited for; an unknown chat takes nothing", () => {
  for (const mode of SEND_MODES) {
    assert.equal(canGoOut(mode, { here: true, elsewhere: true, loading: false }), true, `${mode}: this page's own reply`);
    assert.equal(canGoOut(mode, { here: false, elsewhere: false, loading: false }), true, `${mode}: nothing going`);
    assert.equal(canGoOut(mode, { here: false, elsewhere: true, loading: false }), mode === "queue", `${mode}: a reply going elsewhere`);
    assert.equal(canGoOut(mode, { here: false, elsewhere: false, loading: true }), false, `${mode}: still loading`);
  }
});
