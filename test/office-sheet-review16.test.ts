// Spreadsheets review round 16 (Codex): the filter box lists 500 choices at a time, and Apply changes only what was
// changed in it: a picked value it didn't list stays picked, and Apply with nothing changed is no change at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { filterHidden, newBook } from "../src/office/sheet/model.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { foldText, pickedRule } from "../src/office/sheet/filter.ts";

test("Apply changes only what was changed in the box: Item2500, never listed, stays picked; unchanged, nothing happens", () => {
  const items = Array.from({ length: 2500 }, (_, i) => `Item${String(i + 1).padStart(4, "0")}`);
  let b = ops.setInputs(newBook(["S"]), 0, [{ r: 0, c: 0, text: "Item" }, ...items.map((text, i) => ({ r: i + 1, c: 0, text }))]);
  b = ops.setFilter(b, 0, { r1: 0, c1: 0, r2: 2500, c2: 0 });
  b = ops.setFilterRule(b, 0, 0, { only: ["Item0001", "Item2500"] });
  assert.equal(filterHidden(b.sheets[0]).size, 2498);
  // the box: every choice (2,500), the first 500 listed; what's picked starts as the rule's
  const all = ops.filterChoices(b, 0, 0, Infinity), rule = b.sheets[0].filter!.cols[0], picked = new Set(rule.only!.map(foldText));
  assert.deepEqual([all.length, all.slice(0, 500).some((x) => x.text === "Item2500")], [2500, false], "Item2500 isn't among the choices listed");
  const isPicked = (t: string) => picked.has(foldText(t));
  // Apply with nothing changed: no change (not a rule of the listed choices only, which would drop Item2500)
  assert.equal(pickedRule(all.map((x) => x.text), isPicked, "", rule, false), undefined);
  // Item0001 unticked in the box: Item2500, not listed, stays picked
  picked.delete(foldText("Item0001"));
  const next = pickedRule(all.map((x) => x.text), isPicked, "", rule, true);
  assert.deepEqual(next, { only: ["Item2500"] });
  const after = ops.setFilterRule(b, 0, 0, next!);
  assert.deepEqual([filterHidden(after.sheets[0]).size, filterHidden(after.sheets[0]).has(2500)], [2499, false]);
});
