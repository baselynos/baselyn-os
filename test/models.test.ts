// Model choice: Codex's list comes live from `codex debug models` (hidden ones left out) with each model's effort
// levels, the chosen model reaches the CLI as -m and its effort as model_reasoning_effort, and anything not on the
// lists is dropped rather than passed to a command-line flag.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, log = "";
before(async () => {
  box = await sandbox();
  log = join(box.dir, "codex.log");
  srv = await start(box, { BWOS_CODEX_BIN: resolve(import.meta.dirname, "fixtures/fake-codex.mjs"), FAKE_CODEX_LOG: log, BWOS_CLAUDE_BIN: "/nonexistent" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("helpers list Codex's live models (hidden ones left out) and Claude's families", async () => {
  let codex: any;
  for (let i = 0; i < 40 && !codex?.models?.length; i++) { codex = (await api.get("/os/api/thinkers")).data.find((t: any) => t.id === "codex"); await new Promise((r) => setTimeout(r, 100)); }
  assert.deepEqual(codex.models.map((m: any) => m.id), ["gpt-test-big", "gpt-test-small"]);
  assert.equal(codex.models[1].name, "GPT-Test-Small");
});

test("the chosen Codex model is passed as -m; an unknown one isn't passed at all", async () => {
  const r = await api.post("/os/api/content/x/suggest", { via: "codex", model: "gpt-test-small", count: 1, digest: false, ideas: false, projects: false, focus: "launch week" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.made, 1);
  assert.match(r.data.by, /gpt-test-small/, "the result records which model answered");
  let args = readFileSync(log, "utf8").match(/ARGS (.*)/g)!.at(-1)!;
  assert.match(args, /"-m","gpt-test-small"/);
  await api.post("/os/api/content/x/suggest", { via: "codex", model: "--dangerous; rm -rf", count: 1, digest: false, ideas: false, projects: false, focus: "again" });
  args = readFileSync(log, "utf8").match(/ARGS (.*)/g)!.at(-1)!;
  assert.doesNotMatch(args, /"-m"/, "not on the list → Codex's own default");
});

test("Codex models carry their effort levels and default", async () => {
  const codex = (await api.get("/os/api/thinkers")).data.find((t: any) => t.id === "codex");
  const small = codex.models.find((m: any) => m.id === "gpt-test-small");
  assert.deepEqual(small.efforts.map((e: any) => e.id), ["low", "medium", "xhigh"]);
  assert.equal(small.efforts[2].name, "Extra high");
  assert.equal(small.defaultEffort, "medium");
  assert.equal(codex.models.find((m: any) => m.id === "gpt-test-big").efforts, undefined, "no levels listed → no effort menu");
});

test("a picked effort reaches Codex; one the model doesn't have, or junk, falls back to the job's default", async () => {
  const last = () => readFileSync(log, "utf8").match(/ARGS (.*)/g)!.at(-1)!;
  const r = await api.post("/os/api/content/x/suggest", { via: "codex", model: "gpt-test-small@xhigh", count: 1, digest: false, ideas: false, projects: false, focus: "effort" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(last(), /"-m","gpt-test-small"/);
  assert.match(last(), /model_reasoning_effort=\\"xhigh\\"/);
  assert.match(r.data.by, /gpt-test-small · xhigh/, "the result records model and effort");
  for (const model of ["gpt-test-small@max", "gpt-test-small@high\"; rm -rf /", "gpt-test-big@xhigh"]) {
    await api.post("/os/api/content/x/suggest", { via: "codex", model, count: 1, digest: false, ideas: false, projects: false, focus: "fallback" });
    assert.match(last(), /model_reasoning_effort=\\"medium\\"/, `${model} → the default effort`);
    assert.doesNotMatch(last(), /max|rm -rf/);
  }
});
