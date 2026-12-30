// Every OS a test starts goes through test/helpers.ts `start`, which gives it a home folder and a Hermes home inside
// its own throwaway folder and none of this machine's keys. So no test reads or writes the real home by forgetting to
// say so. Checked on the helper and on a started OS (a start-up hook writes down what the OS itself was given).
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { homes, sandbox, sandboxEnv, start, stop } from "./helpers.ts";

test("a throwaway OS's environment carries only allowed values and its own homes", async () => {
  const box = await sandbox();
  const had = { ...process.env };
  try {
    Object.assign(process.env, { SAMPLE_API_KEY: "made-up", SAMPLE_TOKEN: "made-up", OPENAI_ORG: "made-up", SAMPLE_PLAIN: "drop", BWOS_FAMILY_HELPER: "made-up" });
    const env = sandboxEnv(box);
    assert.deepEqual([env.HOME, env.BWOS_HERMES_HOME], [join(box.dir, "home"), join(box.dir, "home", ".hermes")]);
    assert.deepEqual([env.SAMPLE_API_KEY, env.SAMPLE_TOKEN, env.OPENAI_ORG, env.SAMPLE_PLAIN, env.BWOS_FAMILY_HELPER], Array(5).fill(undefined));
    assert.equal(env.PATH, process.env.PATH);
    assert.deepEqual(homes(box), { HOME: env.HOME, BWOS_HERMES_HOME: env.BWOS_HERMES_HOME });
  } finally {
    for (const name of ["SAMPLE_API_KEY", "SAMPLE_TOKEN", "OPENAI_ORG", "SAMPLE_PLAIN", "BWOS_FAMILY_HELPER"]) {
      if (name in had) process.env[name] = had[name];
      else delete process.env[name];
    }
    rmSync(box.dir, { recursive: true, force: true });
  }
});

test("an OS started with nothing said about homes runs in its own, not this machine's", { timeout: 120_000 }, async () => {
  const box = await sandbox(), seen = join(box.dir, "seen.json");
  const hook = "data:text/javascript,import{writeFileSync}from'node:fs';writeFileSync(process.env.BWOS_SEEN_FILE,JSON.stringify([process.env.HOME,process.env.BWOS_HERMES_HOME]))";
  const server = await start(box, { BWOS_SEEN_FILE: seen, NODE_OPTIONS: `--import=${hook}` });
  try {
    assert.deepEqual(JSON.parse(readFileSync(seen, "utf8")), [join(box.dir, "home"), join(box.dir, "home", ".hermes")]);
    assert.notEqual(join(box.dir, "home"), process.env.HOME);
  } finally { await stop(server); rmSync(box.dir, { recursive: true, force: true }); }
});
