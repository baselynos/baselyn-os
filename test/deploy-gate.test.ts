// The deploy gate (deploy/gate.sh) never lets the tests use a UI built earlier: BWOS_TEST_DIST (a browser test's
// "use this build instead of building this commit's", for an agent's rerun on a busy Mac) is unset before the tests,
// so a deploy can't pass on an old bundle and then ship the new code. The real gate.sh runs here with its two outside
// commands stood in on PATH: `npx` (the lint) passes, and `setsid` (it starts the suite and its watchdog) only notes
// what the test run would have been handed, and starts nothing. A throwaway HOME, so a skip file there can't skip it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GATE = join(import.meta.dirname, "..", "deploy", "gate.sh");

test("the gate runs the tests without BWOS_TEST_DIST, even when the deploy's environment has it", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-"));
  try {
    const bin = join(dir, "bin"), seen = join(dir, "seen");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n");
    // (the suite's line: what it was handed; the watchdog's: nothing started)
    writeFileSync(join(bin, "setsid"), `#!/bin/sh\nif [ "$1" = node ]; then echo "dist=\${BWOS_TEST_DIST-<unset>} args=$*" > "${seen}"; fi\nexit 0\n`);
    for (const f of ["npx", "setsid"]) chmodSync(join(bin, f), 0o755);
    const r = spawnSync("bash", [GATE], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, "home"), BWOS_TEST_DIST: join(dir, "an-old-build") },
      encoding: "utf8", timeout: 30_000,
    });
    assert.equal(r.status, 0, `the gate passed with its stand-ins: ${r.stdout}${r.stderr}`);
    assert.ok(existsSync(seen), `the gate started the tests: ${r.stdout}`);
    const line = readFileSync(seen, "utf8");
    assert.match(line, /args=node --import \.\/test\/own-data\.ts --test /, "the test step is the suite, each file with its own data");
    assert.match(line, /^dist=<unset> /, `the tests were handed no BWOS_TEST_DIST: ${line}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("given test files the gate runs only those, and one that isn't there stops it", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-"));
  try {
    const bin = join(dir, "bin"), seen = join(dir, "seen");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(bin, "setsid"), `#!/bin/sh\nif [ "$1" = node ]; then echo "$*" > "${seen}"; fi\nexit 0\n`);
    for (const f of ["npx", "setsid"]) chmodSync(join(bin, f), 0o755);
    const gate = (...files: string[]) => spawnSync("bash", [GATE, ...files], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, "home") }, encoding: "utf8", timeout: 30_000 });
    const wrong = gate("test/deploy-gate.test.ts", "test/no-such.test.ts");
    assert.equal(wrong.status, 1, wrong.stdout);
    assert.match(wrong.stdout, /no such test file: test\/no-such\.test\.ts/);
    assert.ok(!existsSync(seen), "nothing ran");
    assert.equal(gate("test/deploy-gate.test.ts", "test/songs.test.ts").status, 0);
    assert.match(readFileSync(seen, "utf8"), / test\/deploy-gate\.test\.ts test\/songs\.test\.ts$/m);
    assert.equal(gate().status, 0);
    assert.match(readFileSync(seen, "utf8"), / test\/\*\.test\.ts addons\/\*\/test\/\*\.test\.ts$/m, "none given: the whole suite, as the deploy hook runs it");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
