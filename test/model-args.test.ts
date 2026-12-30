// "<model>@<effort>" → CLI flags. pickModel() (server/models.ts) only ever hands these checked values.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeArgs, codexArgs, modelLabel, splitModel } from "../server/model-args.ts";

test("a choice splits into model and effort", () => {
  assert.deepEqual(splitModel("claude-opus-5-5@high"), { id: "claude-opus-5-5", effort: "high" });
  assert.deepEqual(splitModel("gpt-6-astra"), { id: "gpt-6-astra", effort: "" });
  assert.deepEqual(splitModel(""), { id: "", effort: "" });
});

test("Claude Code gets --model and --effort only when picked", () => {
  assert.deepEqual(claudeArgs("claude-opus-5-5@xhigh"), ["--model", "claude-opus-5-5", "--effort", "xhigh"]);
  assert.deepEqual(claudeArgs("claude-haiku-4-5"), ["--model", "claude-haiku-4-5"]);
  assert.deepEqual(claudeArgs(""), []);
});

test("Codex gets the picked effort, else the job's default, and -m only when a model was picked", () => {
  assert.deepEqual(codexArgs("gpt-6-astra@max", "low"), ["-c", 'model_reasoning_effort="max"', "-m", "gpt-6-astra"]);
  assert.deepEqual(codexArgs("gpt-6-sol", "low"), ["-c", 'model_reasoning_effort="low"', "-m", "gpt-6-sol"]);
  assert.deepEqual(codexArgs("", "medium"), ["-c", 'model_reasoning_effort="medium"']);
});

test("results record the model that answered and the effort picked", () => {
  assert.equal(modelLabel("claude-opus-5-5@high"), "claude-opus-5-5 · high");
  assert.equal(modelLabel("claude-opus-5-5@high", "claude-opus-5-5-20261001"), "claude-opus-5-5-20261001 · high");
  assert.equal(modelLabel("gpt-6-sol"), "gpt-6-sol");
  assert.equal(modelLabel("", "codex"), "codex");
});
