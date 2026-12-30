import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingSave } from "../src/lib/pending-save.ts";

const gate = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

test("failed save retains every edit for an explicit retry", async () => {
  let fail = true, stored = {}, calls = 0;
  const save = pendingSave<Record<string, string>, object>({}, async (body) => { calls++; if (fail) throw new Error("offline"); return body; }, (body) => stored = body);
  save.edit({ title: "draft", nextAction: "review" });
  assert.equal(await save.flush(), false);
  assert.deepEqual(stored, { title: "draft", nextAction: "review" });
  assert.equal(save.snapshot().error, "offline");
  fail = false;
  assert.equal(await save.flush(), true);
  assert.deepEqual(stored, {}); assert.equal(calls, 2);
});

test("older acknowledgement never clears newer edits and concurrent flushes serialize", async () => {
  const first = gate<object>(), second = gate<object>(), seen: object[] = [];
  const save = pendingSave<Record<string, string>, object>({}, (body) => { seen.push(body); return seen.length === 1 ? first.promise : second.promise; }, () => {});
  save.edit({ title: "first" });
  const flight = save.flush();
  save.edit({ title: "second", blocker: "new blocker" });
  assert.equal(save.flush(), flight);
  assert.equal(seen.length, 1);
  first.resolve({ title: "first" }); await Promise.resolve();
  assert.deepEqual(save.snapshot().pending, { title: "second", blocker: "new blocker" });
  assert.deepEqual(seen, [{ title: "first" }, { title: "second", blocker: "new blocker" }]);
  second.resolve(seen[1]); await flight;
  assert.deepEqual(save.snapshot().pending, {});
});

test("restored pending edits are acknowledged, and typing back to the same value still saves the newer revision", async () => {
  const first = gate<object>(), seen: object[] = [];
  const save = pendingSave<Record<string, string>, object>({ title: "restored" }, async (body) => { seen.push(body); if (seen.length === 1) await first.promise; return body; }, () => {});
  const flight = save.flush();
  save.edit({ title: "changed" }); save.edit({ title: "restored" });
  first.resolve({}); await flight;
  assert.equal(seen.length, 2); assert.deepEqual(save.snapshot().pending, {});
});
