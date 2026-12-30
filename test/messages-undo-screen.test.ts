import test from "node:test";
import assert from "node:assert/strict";
import type { ItemView } from "../src/lib/messages.ts";
import { removedLine, removedRow, undoStatus } from "../src/lib/message-undo.ts";

const text: ItemView = { seq: 1, id: "message-number-one", dir: "out", kind: "text", at: 123, text: "Original" };

test("a removal keeps only its place and status, even after an old reply", () => {
  const first = removedRow({ ...text, removed: true, undo: { state: "taking-back" }, out: { state: "delivered" } });
  assert.equal(removedLine(), "You took back a message");
  assert.equal(removedLine("Juniper"), "Juniper took back a message");
  assert.equal(undoStatus(first.undo), "Taking back…");
  assert.equal(first.text, undefined);
  assert.equal(first.out, undefined);
  assert.equal(removedRow(text, first), first);
  const waiting = removedRow({ ...first, undo: { state: "waiting" } }, first);
  assert.equal(undoStatus(waiting.undo), "Waiting for their OS");
  assert.equal(removedRow(first, waiting), waiting);
  const failed = removedRow({ ...waiting, undo: { state: "failed", reason: "identity" } }, waiting);
  assert.equal(undoStatus(failed.undo), "Their OS hasn’t confirmed it.");
  assert.equal(removedRow(first, failed), failed);
  assert.deepEqual(removedRow(waiting, failed), waiting);
  const done = removedRow({ ...waiting, undo: { state: "taken-back" } }, waiting);
  assert.equal(undoStatus(done.undo), undefined);
  assert.equal(removedRow(failed, done), done);
});

import { acceptedRemoval, canUndo } from "../src/lib/message-undo.ts";

test("only a current OS offer for outgoing text or files qualifies", () => {
  const offer: ItemView = { ...text, undo: { state: "available", until: 500, local: false } };
  const file: ItemView = { ...offer, kind: "share", share: { kind: "file", detail: "", title: "Sky" } };
  assert.ok(canUndo(offer, 499));
  assert.ok(canUndo(file, 499));
  assert.ok(!canUndo(offer, 500));
  assert.ok(!canUndo({ ...text, out: { state: "queued" } }, 1));
  assert.ok(!canUndo({ ...file, dir: "in" }, 1));
  assert.ok(!canUndo({ ...offer, removed: true }, 1));
  for (const kind of ["locked", "ask", "answer", "share"] as const) assert.ok(!canUndo({ ...offer, kind }, 1));
  assert.ok(!canUndo({ ...file, share: { ...file.share!, kind: "project" } }, 1));
  const result = { ...text, removed: true, undo: { state: "taken-back" } };
  assert.ok(acceptedRemoval(result, text));
  for (const change of [{ removed: false }, { dir: "in" }, { id: "wrong" }, { seq: 0 }, { undo: {} }])
    assert.equal(acceptedRemoval({ ...result, ...change }, text), undefined);
});

import { RemovalHistory } from "../src/lib/message-undo.ts";

test("repeated change IDs, a missing stretch and a restart cannot restore a message", () => {
  const history = new RemovalHistory();
  assert.equal(history.observe(2, [text.id, text.id]), "changed");
  assert.equal(history.apply(text).text, undefined);
  assert.equal(history.apply(text).undo?.state, "taking-back");
  assert.equal(history.apply({ ...text, dir: "in" }).undo?.state, "taken-back");
  assert.equal(history.apply({ ...text, removed: true, undo: { state: "taking-back" } }).undo?.state, "taking-back");
  assert.equal(history.observe(1, ["stale"]), "stale");
  assert.equal(history.observe(2), "same");
  assert.equal(history.has("stale"), false);
  assert.equal(history.observe(3, ["before", "latest"]), "changed");
  assert.equal(history.has("before"), false);
  assert.ok(history.has("latest"));
  assert.equal(history.observe(132, ["tail"]), "reset");
  assert.equal(history.generation, 1);
  history.minimum = 135;
  assert.equal(history.observe(134, ["older"]), "stale");
  history.reset();
  assert.equal(history.observe(1, ["after"]), "changed");
  assert.equal(history.apply(text).removed, true);
  assert.ok(history.has("tail") && history.has("after"));
});
