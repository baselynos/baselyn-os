// What an agent stopped to ask, in plain words (src/lib/plain-step.ts), against every reason Hermes gives
// (test/fixtures/hermes-approval-reasons.json: the descriptions of its approval patterns, read 2026-12-30).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { plainStep, readable } from "../src/lib/plain-step.ts";

const REASONS: string[] = JSON.parse(readFileSync(new URL("./fixtures/hermes-approval-reasons.json", import.meta.url), "utf8"));
const GENERAL = plainStep("a reason nobody has seen before").title;

test("every reason Hermes gives has a plain line of its own, and none is shown as Hermes wrote it", () => {
  assert.ok(REASONS.length > 100);
  for (const reason of REASONS) {
    const { title, why } = plainStep(reason);
    assert.notEqual(title, GENERAL, `"${reason}" has no plain words yet (src/lib/plain-step.ts KINDS)`);
    assert.ok(title.length <= 70 && why.length <= 140, title);
    assert.ok(!`${title} ${why}`.includes(reason), reason);
    assert.doesNotMatch(title + why, /[<>`$|]|\bstdin\b|\bregex\b|\bsudo\b/i, title);
  }
});

test("the ones that matter most say what they are", () => {
  const said = (reason: string) => plainStep(reason).title;
  assert.equal(said("stop/restart system service"), "Stop or restart a service");
  assert.match(said("SQL DROP"), /^Delete/);
  assert.equal(said("stop/restart system service; SQL DROP"), said("SQL DROP"), "several reasons: named by the most serious");
  assert.match(said("shell command via -c/-lc flag"), /[a-z]/);
});

test("a reason it doesn't know, or none at all, gets a general line and never its own words", () => {
  for (const reason of ["", "frobnicate the qux {json: 1}", "<script>"]) assert.equal(plainStep(reason).title, GENERAL);
});

test("a step nobody could read isn't one to say yes to: blanks, controls and every mark that shows as nothing", () => {
  for (const unseen of ["", " \n\t", "\u00a0\u3000", "\u200b\u2060\ufeff", "\ufe0f", "\u034f", "\u{e0100}", "\u0301", "\u115f\u1160\u3164\uffa0", "\u2800", "\u202e\u0007", null, undefined])
    assert.equal(readable(unseen), false, JSON.stringify(unseen));
  for (const step of ["ls", "  : ", "日本", "é", "e\u0301", "7", "\u200brm x", "👍"]) assert.equal(readable(step), true, step);
});
