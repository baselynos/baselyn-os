// Every Accept all and Reject all, made the editor's way (its own state, every plugin it runs) and decided in the file's
// XML, gives the same document, for every kind of tracked change × where it sits × what's next to it
// (test/office-doc-differential.ts); and the model's way (decideModel: the exports, the oracle, the cross-check before
// every decision in the editor) gives what the editor gives. The XML's way, which the Word oracle holds to Word's own
// answers, also has to hold together (docx-check.ts, the content model included).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compare, differentialCases } from "./office-doc-differential.ts";

test("the editor, the model and the XML decide every combination alike", () => {
  const cases = differentialCases();
  assert.ok(cases.length >= 1000, `${cases.length} combinations`);
  const wrong: string[] = [];
  let decisions = 0;
  for (const c of cases) for (const accept of [true, false]) {
    decisions++;
    const d = compare(c.files, accept);
    if (d.length) wrong.push(`${c.name} ${accept ? "accept" : "reject"}: ${d.slice(0, 3).join(" || ")}`);
  }
  console.log(`ℹ ${cases.length} combinations, ${decisions} decisions, ${wrong.length} disagreeing`);
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${decisions} decisions disagree`);
});
