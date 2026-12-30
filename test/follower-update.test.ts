// deploy/template/update.sh, the update every follower runs after the owner's deploy (Atlas does Atlas). A follower on main only
// fast-forwards; one on a branch of its own gets main merged in. A collision, a failed build or a server that doesn't
// come back leaves it on what it had, and says so in ~/.cache/<name>-update.status. npm, npx, systemctl, journalctl,
// curl and sleep are stand-ins here; git is real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const SCRIPT = join(import.meta.dirname, "..", "deploy", "template", "update.sh");

// The stand-ins. A tree with BREAKS_BUILD in it fails tsc; one with CRASHES in it doesn't start.
const STUBS: Record<string, string> = {
  npm: `echo "npm $*" >> "$HOME/calls"; [ -z "\${NPM_FAIL:-}" ]`,
  npx: `echo "npx $*" >> "$HOME/calls"
case "$1" in
  tsc) [ ! -e BREAKS_BUILD ] ;;
  vite) out=dist; while [ $# -gt 0 ]; do [ "$1" = --outDir ] && out="$2"; shift; done; mkdir -p "$out"; git rev-parse --short HEAD > "$out/index.html" ;;
esac`,
  systemctl: `S="$HOME/unit-state"
case "$*" in
  *" cat "*) exit 0 ;;
  *restart*) echo "restart $(git -C "$OSDIR" rev-parse --short HEAD)" >> "$HOME/calls"; if [ -e "$OSDIR/CRASHES" ] || [ -n "\${ALWAYS_CRASH:-}" ]; then echo failed > "$S"; else echo active > "$S"; fi ;;
  *"show -p ActiveState"*) cat "$S" ;;
  *is-active*) [ "$(cat "$S")" = active ] ;;
esac`,
  journalctl: `[ "$(cat "$HOME/unit-state")" = active ] && echo "Test OS server on http://0.0.0.0:4100"; true`,
  curl: `echo 200`,
  sleep: `true`,
};

type Box = { home: string; origin: string; os: string; work: string };

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commit(dir: string, files: Record<string, string | null>, msg: string) {
  for (const [f, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, f)); else writeFileSync(join(dir, f), body);
  }
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", msg);
  return git(dir, "rev-parse", "--short", "HEAD");
}

// The core's repo (origin), the owner's working clone of it, and the follower's clone with a built UI, "running".
function box(): Box {
  const root = mkdtempSync(join(tmpdir(), "bwos-update-"));
  const b: Box = { home: join(root, "home"), origin: join(root, "origin.git"), os: join(root, "home", "os"), work: join(root, "work") };
  mkdirSync(join(b.home, "bin"), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(b.home, "bin", name), `#!/bin/bash\n${body}\n`); chmodSync(join(b.home, "bin", name), 0o755);
  }
  writeFileSync(join(b.home, "unit-state"), "active");
  git(root, "init", "-q", "--bare", b.origin);
  git(root, "clone", "-q", b.origin, b.work);
  commit(b.work, { "package.json": "{}\n", "package-lock.json": "{\"v\":1}\n", "app.txt": "one\ntwo\nthree\n" }, "start");
  git(b.work, "push", "-q", "origin", "main");
  git(root, "clone", "-q", b.origin, b.os);
  git(b.os, "config", "user.name", "Atlas"); git(b.os, "config", "user.email", "atlas@t");
  mkdirSync(join(b.os, "dist")); writeFileSync(join(b.os, "dist", "index.html"), "old");
  writeFileSync(join(b.os, ".gitignore"), "dist*\n"); git(b.os, "add", ".gitignore"); git(b.os, "commit", "-q", "-m", "ignore");
  git(b.os, "push", "-q", "origin", "main"); git(b.work, "pull", "-q");
  return b;
}
function run(b: Box, env: Record<string, string> = {}) {
  const r = spawnSync("bash", [SCRIPT, "--dir", b.os, "--name", "testos"], {
    encoding: "utf8",
    env: { PATH: `${join(b.home, "bin")}:${process.env.PATH}`, HOME: b.home, OSDIR: b.os, ...env },
  });
  const status = Object.fromEntries(readFileSync(join(b.home, ".cache", "testos-update.status"), "utf8")
    .trim().split("\n").map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { code: r.status, out: r.stdout + r.stderr, status };
}
const head = (b: Box) => git(b.os, "rev-parse", "--short", "HEAD");
const clean = (b: Box) => git(b.os, "status", "--porcelain", "--untracked-files=no") === "" && !existsSync(join(b.os, ".git", "MERGE_HEAD"));
const ui = (b: Box) => readFileSync(join(b.os, "dist", "index.html"), "utf8").trim();

test("a follower on main fast-forwards, builds, restarts and says LIVE", () => {
  const b = box();
  const core = commit(b.work, { "app.txt": "one\nTWO\nthree\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.equal(head(b), core);
  assert.equal(ui(b), core);
  assert.equal(r.status.state, "ok"); assert.equal(r.status.detail, `LIVE ${core}`);
  assert.equal(run(b).status.detail, "up to date");
});

test("a follower's main with commits of its own stops: that work belongs on a branch", () => {
  const b = box();
  const own = commit(b.os, { "mine.txt": "x\n" }, "on main by mistake");
  commit(b.work, { "app.txt": "one\nTWO\nthree\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1);
  assert.equal(head(b), own);
  assert.equal(r.status.state, "conflict");
  assert.match(r.status.detail, /branch of its own/);
});

test("a follower on its own branch gets main merged in, and keeps its own work", () => {
  const b = box();
  git(b.os, "switch", "-q", "-c", "atlas");
  commit(b.os, { "atlas.txt": "robin's look\n" }, "Atlas: a look");
  const core = commit(b.work, { "app.txt": "one\nTWO\nthree\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.equal(git(b.os, "branch", "--show-current"), "atlas");
  assert.equal(readFileSync(join(b.os, "atlas.txt"), "utf8"), "robin's look\n");
  assert.equal(readFileSync(join(b.os, "app.txt"), "utf8"), "one\nTWO\nthree\n");
  assert.equal(git(b.os, "rev-list", "--count", `${core}..HEAD`), "2", "Atlas's commit and the merge");
  assert.match(git(b.os, "log", "-1", "--format=%an %s"), new RegExp(`^OS update Merge the core's main \\(${core}\\) into atlas$`));
  assert.equal(r.status.state, "ok"); assert.equal(r.status.branch, "atlas"); assert.equal(r.status.core, core);
  assert.equal(ui(b), head(b));
  // The next deploy merges again on top; nothing of Atlas's is lost.
  commit(b.os, { "atlas2.txt": "more\n" }, "Atlas: more");
  commit(b.work, { "app.txt": "ONE\nTWO\nthree\n" }, "core again"); git(b.work, "push", "-q");
  assert.equal(run(b).code, 0);
  assert.ok(existsSync(join(b.os, "atlas2.txt")));
  assert.equal(readFileSync(join(b.os, "app.txt"), "utf8"), "ONE\nTWO\nthree\n");
});

test("a collision is undone and named; the branch, the UI and the server stay as they were", () => {
  const b = box();
  git(b.os, "switch", "-q", "-c", "atlas");
  const was = commit(b.os, { "app.txt": "one\natlas\nthree\n" }, "Atlas changes line two");
  commit(b.work, { "app.txt": "one\ncore\nthree\n" }, "core changes line two"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 3);
  assert.equal(head(b), was);
  assert.ok(clean(b), "no half-merge left");
  assert.equal(ui(b), "old");
  assert.ok(!existsSync(join(b.home, "calls")), "no npm, no build, no restart");
  assert.equal(r.status.state, "conflict");
  assert.match(r.status.detail, /app\.txt/);
  assert.match(r.status.detail, new RegExp(`atlas is still ${was}`));
});

test("a merge that doesn't build goes back: code and node_modules as they were", () => {
  const b = box();
  git(b.os, "switch", "-q", "-c", "atlas");
  const was = commit(b.os, { "atlas.txt": "x\n" }, "Atlas");
  commit(b.work, { "BREAKS_BUILD": "", "package-lock.json": "{\"v\":2}\n" }, "core breaks the build"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1);
  assert.equal(head(b), was);
  assert.ok(clean(b));
  assert.equal(ui(b), "old");
  const calls = readFileSync(join(b.home, "calls"), "utf8");
  assert.equal(calls.match(/npm ci/g)?.length, 2, "once for the merge, once to put the old lockfile's back");
  assert.doesNotMatch(calls, /restart/);
  assert.equal(r.status.state, "failed");
});

test("a merge that builds but doesn't start goes back and runs the old one again", () => {
  const b = box();
  git(b.os, "switch", "-q", "-c", "atlas");
  const was = commit(b.os, { "atlas.txt": "x\n" }, "Atlas");
  commit(b.work, { "CRASHES": "" }, "core crashes on start"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.equal(head(b), was);
  assert.equal(ui(b), "old");
  assert.ok(existsSync(join(b.os, "dist.failed")));
  assert.match(readFileSync(join(b.home, "calls"), "utf8"), new RegExp(`restart ${was}\\s*$`));
  assert.equal(readFileSync(join(b.home, "unit-state"), "utf8").trim(), "active");
  assert.equal(r.status.state, "failed");
  assert.match(r.status.detail, /didn't start; back on/);
});

test("when the old one doesn't start either, it says broken", () => {
  const b = box();
  commit(b.work, { "app.txt": "x\n" }, "core"); git(b.work, "push", "-q");
  const r = run(b, { ALWAYS_CRASH: "1" });
  assert.equal(r.code, 1);
  assert.equal(r.status.state, "broken");
});

test("uncommitted changes (the agent mid-edit) stop it with nothing touched", () => {
  const b = box();
  git(b.os, "switch", "-q", "-c", "atlas");
  const was = commit(b.os, { "atlas.txt": "x\n" }, "Atlas");
  writeFileSync(join(b.os, "atlas.txt"), "half-typed\n");
  commit(b.work, { "app.txt": "x\n" }, "core"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1);
  assert.equal(head(b), was);
  assert.equal(readFileSync(join(b.os, "atlas.txt"), "utf8"), "half-typed\n");
  assert.equal(r.status.state, "waiting");
  assert.ok(!existsSync(join(b.home, "calls")), "no npm, no build, no restart");
});

// Claude Code and Codex come after the OS update (deploy/template/agent-tools.sh, test/agent-tools.test.ts).
const TOOLS = "deploy/template/agent-tools.sh", PINS = "deploy/template/agent-tools.versions";
function withTools(b: Box, script: string) {
  mkdirSync(join(b.work, "deploy", "template"), { recursive: true });
  const core = commit(b.work, { [TOOLS]: script, [PINS]: "# what this release ran with\nclaude=2.0.1\ncodex=0.9.0\n" }, "agent tools");
  git(b.work, "push", "-q");
  return core;
}

test("after a good update the agent tools are brought to this release's versions, or the main server's", () => {
  const b = box();
  withTools(b, `echo "tools $* state=$(sed -n 's/^state=//p' "$HOME/.cache/testos-update.status")" >> "$HOME/calls"\n`);
  assert.equal(run(b).code, 0);
  const calls = () => readFileSync(join(b.home, "calls"), "utf8").trim().split("\n");
  assert.match(calls().at(-1)!, /^tools update claude=2\.0\.1 codex=0\.9\.0 +--wait 600 state=ok$/, "last, with the OS already live");
  commit(b.work, { "app.txt": "again\n" }, "core again"); git(b.work, "push", "-q");
  assert.equal(run(b, { BWOS_AGENT_TOOLS: "claude=2.0.5 codex=0.9.1" }).code, 0);
  assert.match(calls().at(-1)!, /^tools update claude=2\.0\.5 codex=0\.9\.1 --wait 600 state=ok$/);
});

test("an agent tool that fails never fails the OS update, and a failed OS update never touches the tools", () => {
  const b = box();
  const core = withTools(b, `echo tools >> "$HOME/calls"; echo "codex: FAILED"; exit 1\n`);
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.equal(r.status.state, "ok"); assert.equal(head(b), core);
  assert.match(r.out, /codex: FAILED/);
  commit(b.work, { BREAKS_BUILD: "x\n" }, "breaks"); git(b.work, "push", "-q");
  assert.notEqual(run(b).code, 0);
  assert.equal(readFileSync(join(b.home, "calls"), "utf8").match(/^tools$/gm)?.length, 1);
});

test("a LaunchAgent is restarted and checked, including the rollback of a bad build", () => {
  const b = box();
  mkdirSync(join(b.home, "Library/LaunchAgents"), { recursive: true });
  writeFileSync(join(b.home, "Library/LaunchAgents/app.baselynos.testos.plist"), "test");
  mkdirSync(join(b.home, ".config/testos"), { recursive: true });
  writeFileSync(join(b.home, ".config/testos/config.json"), '{"port":4150}');
  writeFileSync(join(b.home, "bin/launchctl"), `#!/bin/bash
case "$1" in
  kickstart) echo "$*" >> "$HOME/launches" ;;
  print) [ -e "$OSDIR/CRASHES" ] || echo "state = running" ;;
esac\n`, { mode: 0o755 });
  const good = commit(b.work, { "app.txt": "new" }, "new release");
  git(b.work, "push", "-q");
  assert.equal(run(b, { NODE_ENV: "production" }).status.detail, "LIVE " + good);
  assert.match(readFileSync(join(b.home, "calls"), "utf8"), /npm ci .*--include=dev/);
  commit(b.work, { CRASHES: "yes" }, "broken release");
  git(b.work, "push", "-q");
  assert.equal(run(b).status.state, "failed");
  assert.equal(head(b), good);
  assert.equal(ui(b), good);
  assert.equal(readFileSync(join(b.home, "launches"), "utf8"), ("kickstart -k gui/" + process.getuid!() + "/app.baselynos.testos\n").repeat(3));
});
