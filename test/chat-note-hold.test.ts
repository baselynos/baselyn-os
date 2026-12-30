// The chat note's one-carrier-per-chat hold (server/chat-note.ts turn): a send that keeps its stream open forever (Hermes'
// keep-alives, never an end) holds it for at most the time limit; after that the next send carries the note. In-process,
// on a throwaway config and data folder, with a stand-in clock.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-note-hold-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4198, library: { root: join(dir, "lib") }, hermes: { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const { turn } = await import("../server/chat-note.ts");
after(() => rmSync(dir, { recursive: true, force: true }));

const HEAD = /^\[About this chat — from /;

test("a send that never ends holds the note for the time limit only; then another send carries it, and the old one can't take it back", () => {
  let t = 1_000_000;
  const clock = () => t, holdMs = 10 * 60_000;
  const stuck = turn("default", "hold_1", { clock, holdMs })!;
  assert.match(stuck.input("first"), HEAD, "the first send carries it");
  stuck.onRun("run.started", { run_id: "r1" }); // ...and its stream stays open: keep-alives, no end
  t += holdMs - 1;
  assert.doesNotMatch(turn("default", "hold_1", { clock, holdMs })!.input("second"), HEAD, "within the limit another send goes without");
  t += 1;
  const next = turn("default", "hold_1", { clock, holdMs })!;
  assert.match(next.input("third"), HEAD, "past the limit the next send carries it");
  stuck.done(); // the old stream finally ends: it mustn't free the newer send's hold
  assert.doesNotMatch(turn("default", "hold_1", { clock, holdMs })!.input("fourth"), HEAD, "the newer send still holds it");
  next.done();
  assert.match(turn("default", "hold_1", { clock, holdMs })!.input("fifth"), HEAD, "freed when its holder ends");
});

test("the default limit is ten minutes", () => {
  let t = 5_000_000;
  const clock = () => t;
  assert.match(turn("default", "hold_2", { clock })!.input("a"), HEAD);
  t += 10 * 60_000 - 1;
  assert.doesNotMatch(turn("default", "hold_2", { clock })!.input("b"), HEAD);
  t += 1;
  assert.match(turn("default", "hold_2", { clock })!.input("c"), HEAD);
});
