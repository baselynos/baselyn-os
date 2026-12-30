// Fix pass 1, F1: the keys the secret card loads into this OS's own places (src/lib/secret-card.ts OS_PLACES) are the
// core's sealed secrets. At start (server/seal.ts, the server's first import) each one leaves process.env and is kept
// only in server/child-env.ts, where secret() answers it; one loaded while the OS runs (keepSecret) never goes into
// process.env at all. No child gets one: not childEnv() in any form, not an OS terminal, not a real process started with
// them. Run in a child Node so the sealing happens as it does in the server, first. Every value here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { OS_PLACES } from "../src/lib/secret-card.ts";

const ROOT = join(import.meta.dirname, "..");

test("every OS place's key is sealed at start, gone from process.env, answered by secret(), and reaches no child", () => {
  const names = Object.values(OS_PLACES).map((p) => p.env);
  const values = Object.fromEntries(names.map((n, i) => [n, `made-up-sealed-${i}-${n.toLowerCase()}`]));
  const script = `
    await import(${JSON.stringify(join(ROOT, "server", "seal.ts"))});
    const ce = await import(${JSON.stringify(join(ROOT, "server", "child-env.ts"))});
    const { spawnSync } = await import("node:child_process");
    const names = ${JSON.stringify(names)}, out = {};
    for (const n of names) {
      const envs = { plain: ce.childEnv(), bare: ce.childEnv({ bare: true }), all: ce.childEnv({ groups: Object.keys(ce.GROUPS) }), terminal: ce.terminalEnv() };
      const child = spawnSync("/usr/bin/env", [], { env: ce.childEnv(), encoding: "utf8" }).stdout;
      out[n] = { sealed: ce.isSealed(n), inProcess: n in process.env, secret: ce.secret(n),
        inChildEnv: Object.entries(envs).filter(([, e]) => n in e).map(([k]) => k), inChild: child.includes(n + "=") };
    }
    // a key loaded while the OS runs (the secret card's own write): kept, never put in process.env
    ce.keepSecret(names[0], "made-up-loaded-later");
    out.loaded = { inProcess: names[0] in process.env, secret: ce.secret(names[0]), inChild: spawnSync("/usr/bin/env", [], { env: ce.childEnv(), encoding: "utf8" }).stdout.includes("made-up-loaded-later") };
    process.stdout.write(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent-made-up-home", ...values } });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  for (const n of names) {
    assert.deepEqual(got[n], { sealed: true, inProcess: false, secret: values[n], inChildEnv: [], inChild: false }, n);
  }
  assert.deepEqual(got.loaded, { inProcess: false, secret: "made-up-loaded-later", inChild: false });
  for (const v of Object.values(values)) assert.ok(!r.stderr.includes(v));
});
