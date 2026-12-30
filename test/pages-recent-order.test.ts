// Pages' recent list (the phone's Recent tab, the title bar's search before you type) puts the newest first, and pages
// changed in the same instant (a helper or an import making many at once) keep one order between loads: the one made
// last comes first, as it would a millisecond later. Until 2026-12-05 they were sorted by the time alone, so ties came
// back in whatever order the sort left them, and the phone's Recent tab showed a different first page from run to run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sandbox, useSandbox } from "./helpers.ts";

test("pages changed in the same millisecond are listed last-made first, every time", async () => {
  const box = await sandbox();
  useSandbox(box);
  const pages = await import("../server/pages.ts");
  const Real = Date, at = Real.now();
  // (every Date in here reads one instant while these are made)
  const Frozen = function (this: unknown, ...args: unknown[]) { return Reflect.construct(Real, args.length ? args : [at], new.target ?? Real); } as unknown as DateConstructor;
  Frozen.prototype = Real.prototype; Object.setPrototypeOf(Frozen, Real); Frozen.now = () => at;
  globalThis.Date = Frozen;
  let made: string[];
  try { made = Array.from({ length: 30 }, (_, i) => pages.create({ title: `Note ${i + 1}` }).id); }
  finally { globalThis.Date = Real; }
  const later = pages.create({ title: "Later" }).id;
  for (let n = 0; n < 3; n++) assert.deepEqual(pages.recent(50).recent.map((page) => page.id), [later, ...made.toReversed()]);
});
