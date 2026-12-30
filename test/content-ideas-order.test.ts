// Content → Ideas lists the newest first, and ideas saved in the same instant (a crew agent filing several at once, a
// paste of many links) keep one order between loads: the one saved last comes first, as it would a millisecond later.
// Until 2026-12-05 they were sorted by the time alone, so ties came back in whatever order the sort left them, and
// the phone's Ideas page showed a different first card from run to run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, useSandbox } from "./helpers.ts";

test("ideas saved in the same millisecond are listed last-saved first, every time", async () => {
  const box = await sandbox();
  useSandbox(box);
  const content = await import("../server/content.ts");
  const Real = Date, at = Real.now();
  // (every Date in here reads one instant while these are saved)
  const Frozen = function (this: unknown, ...args: unknown[]) { return Reflect.construct(Real, args.length ? args : [at], new.target ?? Real); } as unknown as DateConstructor;
  Frozen.prototype = Real.prototype; Object.setPrototypeOf(Frozen, Real); Frozen.now = () => at;
  globalThis.Date = Frozen;
  let saved: string[];
  try { saved = ["First", "Second", "Third", "Fourth", "Fifth"].map((title) => content.addIdea({ title }).id); }
  finally { globalThis.Date = Real; }
  assert.equal(new Set(content.ideas().map((idea) => idea.createdAt)).size, 1, "all saved in one instant");
  const later = content.addIdea({ title: "Sixth" }).id;
  for (let n = 0; n < 3; n++) assert.deepEqual(content.ideas().map((idea) => idea.id), [later, ...saved.toReversed()]);
});
