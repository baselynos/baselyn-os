// The deploy gate (deploy/gate.sh) never lets the tests use a UI built earlier from outside: both BWOS_TEST_DIST and
// external BWOS_GATE_DIST are cleared before the tests, so a deploy can't pass on an old bundle and ship new code.
// Instead, the gate builds ONE fresh UI bundle from this commit into its own temp folder (BWOS_GATE_DIST), removes it
// on exit, enforces a per-file timeout, streams live failure names, records passed files for SHA resume, and retries
// up to 5 failed files once by themselves when BWOS_GATE_AGAIN=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const GATE = join(import.meta.dirname, "..", "deploy", "gate.sh");

test("the gate strips external BWOS_TEST_DIST and BWOS_GATE_DIST, and builds its own fresh dist once when needed", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-"));
  try {
    const bin = join(dir, "bin"), seen = join(dir, "seen");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n");
    writeFileSync(
      join(bin, "setsid"),
      `#!/bin/sh\nif [ "$1" = node ]; then echo "test_dist=\${BWOS_TEST_DIST-<unset>} gate_dist=\${BWOS_GATE_DIST-<unset>} args=$*" > "${seen}"; fi\nexit 0\n`,
    );
    for (const f of ["npx", "setsid"]) chmodSync(join(bin, f), 0o755);
    const fakeOld = join(dir, "an-old-build");
    const r = spawnSync("bash", [GATE], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: join(dir, "home"),
        BWOS_TEST_DIST: fakeOld,
        BWOS_GATE_DIST: fakeOld,
      },
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.equal(r.status, 0, `the gate passed with its stand-ins: ${r.stdout}${r.stderr}`);
    assert.ok(existsSync(seen), `the gate started the tests: ${r.stdout}`);
    const line = readFileSync(seen, "utf8");
    assert.match(line, /args=node --import \.\/test\/own-data\.ts --test /, "the test step is the suite, each file with its own data");
    assert.match(line, /^test_dist=<unset> /, `the tests were handed no BWOS_TEST_DIST: ${line}`);
    const m = line.match(/gate_dist=([^ ]+)/);
    assert.ok(m && m[1] !== "<unset>" && m[1] !== fakeOld, `gate built its own fresh dist, never the caller's: ${line}`);
    assert.ok(!existsSync(m[1]), `gate removed its temp dist on exit: ${m[1]}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("given test files the gate runs only those, skips UI build for non-browser files, and stops on a missing file", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-"));
  try {
    const bin = join(dir, "bin"), seen = join(dir, "seen");
    mkdirSync(bin);
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n");
    writeFileSync(join(bin, "setsid"), `#!/bin/sh\nif [ "$1" = node ]; then echo "gate_dist=\${BWOS_GATE_DIST-<unset>} $*" > "${seen}"; fi\nexit 0\n`);
    for (const f of ["npx", "setsid"]) chmodSync(join(bin, f), 0o755);
    const gate = (...files: string[]) => spawnSync("bash", [GATE, ...files], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, "home") }, encoding: "utf8", timeout: 60_000 });
    const wrong = gate("test/deploy-gate.test.ts", "test/no-such.test.ts");
    assert.equal(wrong.status, 1, wrong.stdout);
    assert.match(wrong.stdout, /no such test file: test\/no-such\.test\.ts/);
    assert.ok(!existsSync(seen), "nothing ran");
    const nonBrowser = gate("test/deploy-gate.test.ts", "test/songs.test.ts");
    assert.equal(nonBrowser.status, 0, nonBrowser.stdout + nonBrowser.stderr);
    const nonBrowserSeen = readFileSync(seen, "utf8");
    assert.match(nonBrowserSeen, /^gate_dist=<unset> /, "no UI build when no browser test is in scope");
    assert.match(nonBrowserSeen, / test\/deploy-gate\.test\.ts test\/songs\.test\.ts$/m);
    assert.equal(gate().status, 0);
    assert.match(readFileSync(seen, "utf8"), / test\/\*\.test\.ts addons\/\*\/test\/\*\.test\.ts$/m, "none given: the whole suite, as the deploy hook runs it");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// The second try (BWOS_GATE_AGAIN), live failure names, passed-file checkpointing, and per-file timeout:
// runs the real gate.sh + real test runner + real own-data.ts in a throwaway repo.
function secondTry(files: Record<string, string>, env: NodeJS.ProcessEnv = { BWOS_GATE_AGAIN: "1" }) {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-again-"));
  try {
    const bin = join(dir, "bin"), repo = join(dir, "repo"), runs = join(dir, "runs"), passedFile = join(dir, "passed.txt");
    for (const d of [bin, join(repo, "deploy"), join(repo, "test"), runs, join(dir, "home")]) mkdirSync(d, { recursive: true });
    for (const f of ["gate.sh", "failed-tests.mjs"]) cpSync(join(GATE, "..", f), join(repo, "deploy", f));
    cpSync(join(import.meta.dirname, "own-data.ts"), join(repo, "test", "own-data.ts"));
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, "npx"), 0o755);
    if (process.platform !== "linux") {   // a Mac has no setsid
      writeFileSync(join(bin, "setsid"), "#!/usr/bin/perl\nuse POSIX; POSIX::setsid(); exec @ARGV;\n"); chmodSync(join(bin, "setsid"), 0o755);
    }
    const top = (name: string) => `import { test } from "node:test"; import { appendFileSync, readFileSync } from "node:fs";
const note = ${JSON.stringify(runs)} + "/${name}"; appendFileSync(note, "x"); const run = readFileSync(note, "utf8").length;\n`;
    for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, `test/${name}.test.ts`), top(name) + body);
    const own = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BWOS_|NODE_TEST_|NODE_OPTIONS)/.test(k)));
    const r = spawnSync("bash", [join(repo, "deploy/gate.sh")], {
      env: { ...own, PATH: `${bin}:${process.env.PATH}`, HOME: join(dir, "home"), BWOS_GATE_PASSED_FILE: passedFile, ...env },
      encoding: "utf8",
      timeout: 60_000,
    });
    const ran = Object.fromEntries(Object.keys(files).map((n) => [n, existsSync(join(runs, n)) ? readFileSync(join(runs, n), "utf8").length : 0]));
    const passed = existsSync(passedFile) ? readFileSync(passedFile, "utf8").trim().split("\n").filter(Boolean).sort() : [];
    return { status: r.status, out: r.stdout + r.stderr, stderr: r.stderr, last: r.stdout.trim().split("\n").at(-1) ?? "", ran, passed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const GOOD = `test("fine", () => {});`, BAD = `test("always wrong", () => { throw new Error("no"); });`;
const ONCE = `test("a slow moment", async (t) => { await t.test("the slow part", () => { if (run === 1) throw new Error("late"); }); });`;

test("a file that failed once and passes by itself: the gate passes, names it immediately and in summary, and records both passed files", () => {
  const r = secondTry({ good: GOOD, once: ONCE });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stderr, /!! fail: test\/once\.test\.ts — the slow part/, "live failure printed immediately");
  assert.match(r.out, /^== gate: second try: test\/once\.test\.ts passed by itself after it failed once \("the slow part"\)$/m);
  assert.match(r.last, /^== gate: passed in \d+s$/);
  assert.deepEqual(r.ran, { good: 1, once: 2 }, "only the one that failed ran again");
  assert.deepEqual(r.passed, ["test/good.test.ts", "test/once.test.ts"], "both files checkpointed as passed");
});

test("a file that fails twice fails the gate, by name, and only the passing file is checkpointed", () => {
  const r = secondTry({ bad: BAD, once: ONCE });
  assert.equal(r.status, 1, r.out);
  assert.match(r.last, /^== gate: tests failed \(above\) after \d+s, twice in: test\/bad\.test\.ts; nothing deployed$/);
  assert.doesNotMatch(r.out, /second try: test\/bad/);
  assert.deepEqual(r.ran, { bad: 2, once: 2 });
  assert.deepEqual(r.passed, ["test/once.test.ts"], "failing file is never checkpointed as passed");
});

test("a file that dies before its tests gets its second try too", () => {
  const once = secondTry({ good: GOOD, dies: `if (run === 1) process.exit(3); ${GOOD}` });
  assert.equal(once.status, 0, once.out);
  assert.match(once.out, /second try: test\/dies\.test\.ts passed/);
  const always = secondTry({ good: GOOD, dies: `process.exit(3);` });
  assert.equal(always.status, 1, always.out);
  assert.deepEqual(always.ran, { good: 1, dies: 2 });
  assert.deepEqual(always.passed, ["test/good.test.ts"]);
});

test("no second try when many files fail, and none for a deploy, which doesn't ask", () => {
  const many = secondTry(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`once${i}`, ONCE])));
  assert.equal(many.status, 1, many.out);
  assert.match(many.out, /no second try: 6 files failed/);
  assert.ok(Object.values(many.ran).every((n) => n === 1), JSON.stringify(many.ran));
  const deploy = secondTry({ good: GOOD, once: ONCE }, {});
  assert.equal(deploy.status, 1, deploy.out);
  assert.deepEqual(deploy.ran, { good: 1, once: 1 });
});

test("per-file timeout kills a wedged test file fast without killing the whole run, and checkpoints passing files", () => {
  const r = secondTry(
    { good: GOOD, wedged: `test("never ends", () => new Promise(() => setInterval(() => {}, 250)));` },
    { BWOS_GATE_AGAIN: "1", BWOS_GATE_SECONDS: "30", BWOS_GATE_FILE_SECONDS: "2" },
  );
  assert.equal(r.status, 1, r.out);
  assert.doesNotMatch(r.last, /tests ran past/, "per-file timeout stops the hung file before the whole-run limit");
  assert.match(r.last, /twice in: test\/wedged\.test\.ts/);
  assert.deepEqual(r.passed, ["test/good.test.ts"], "passing neighbor is saved for resume");
});

test("out-of-process per-file watchdog kills even a synchronous infinite busy-loop", () => {
  const r = secondTry(
    { good: GOOD, syncspin: `test("busy spin", () => { const end = Date.now() + 20_000; while (Date.now() < end) {} });` },
    { BWOS_GATE_AGAIN: "0", BWOS_GATE_SECONDS: "30", BWOS_GATE_FILE_SECONDS: "2" },
  );
  assert.equal(r.status, 1, r.out);
  assert.doesNotMatch(r.last, /tests ran past/, "external watchdog killed only the spinning worker");
  assert.match(r.out, /exceeded 2s file limit/);
  assert.deepEqual(r.passed, ["test/good.test.ts"], "passing file checkpointed, spinning file never checkpointed");
});

test("a file whose assertions pass and then exits nonzero (even when a test is named after its file) is never checkpointed as passed", () => {
  const r = secondTry(
    {
      good: GOOD,
      namedGood: `test("test/namedGood.test.ts", () => {});`,
      late3: `test("passes first", () => {}); process.on("beforeExit", () => process.exit(3));`,
      late124: `test("passes first", () => {}); process.on("exit", () => process.exit(124));`,
      namedFail: `test("test/namedFail.test.ts", () => {}); test(import.meta.filename, () => {}); process.on("exit", () => process.exit(124));`,
    },
    { BWOS_GATE_AGAIN: "0", BWOS_GATE_FILE_SECONDS: "0" },
  );
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(
    r.passed,
    ["test/good.test.ts", "test/namedGood.test.ts"],
    "only cleanly exited passing files are checkpointed, never file-named tests with late nonzero exits (and FILE_SECONDS=0 works on Bash 3.2)",
  );
});

test("BWOS_GATE_REQUIRE_TESTS=1 fails instead of exiting 0 when gate-skip-tests exists", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-gate-skip-"));
  try {
    const bin = join(dir, "bin"), home = join(dir, "home");
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(home, ".config", "bruce-works-os"), { recursive: true });
    writeFileSync(join(home, ".config", "bruce-works-os", "gate-skip-tests"), "");
    writeFileSync(join(bin, "npx"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, "npx"), 0o755);
    const r = spawnSync("bash", [GATE, "test/songs.test.ts"], {
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, BWOS_GATE_REQUIRE_TESTS: "1" },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /tests are required here/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a run stopped at its whole-run time limit gets no second try", () => {
  const r = secondTry(
    { once: ONCE, stuck: `test("never ends", () => new Promise(() => setInterval(() => {}, 1000)));` },
    { BWOS_GATE_AGAIN: "1", BWOS_GATE_SECONDS: "4", BWOS_GATE_FILE_SECONDS: "60" },
  );
  assert.equal(r.status, 1, r.out);
  assert.match(r.last, /tests ran past/);
  assert.deepEqual(r.ran, { once: 1, stuck: 1 });
});
