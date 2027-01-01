// Self-service OS updates (server/updates.ts, /os/api/updates*) and clean private core-release mirror
// (deploy/vm/publish-core-release.sh). Runs against throwaway git repos and a stand-in updater script.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { AGENT_KEY, TOKEN, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const PUBLISH = join(REPO, "deploy", "vm", "publish-core-release.sh");
const PROMOTE = join(REPO, "deploy", "vm", "promote-stable.sh");
const temps: string[] = [];
const servers: ReturnType<typeof start> extends Promise<infer S> ? S[] : never[] = [];

after(async () => {
  for (const s of servers) await stop(s);
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  }).trim();
}

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

test("Settings Updates API checks for updates, guards owner-only access, runs detached updater, and blocks dirty repos", async () => {
  const work = makeTemp("bwos-updates-test-");
  const remoteBare = join(work, "core-release.git");
  const authorClone = join(work, "author");
  const installClone = join(work, "install");
  const statusDir = join(work, "status");
  const fakeScript = join(work, "fake-update.sh");
  mkdirSync(remoteBare, { recursive: true });
  mkdirSync(authorClone, { recursive: true });
  mkdirSync(statusDir, { recursive: true });

  // Seed bare core-release repo with one initial commit
  git(remoteBare, "init", "--bare", "-b", "main");
  git(authorClone, "init", "-b", "main");
  writeFileSync(join(authorClone, "README.md"), "v1\n");
  git(authorClone, "add", "-A");
  git(authorClone, "commit", "-m", "Initial standard OS release");
  git(authorClone, "remote", "add", "origin", remoteBare);
  git(authorClone, "push", "-u", "origin", "main");

  // Clone as an outside install (like Joel's VPS) on its own custom branch
  git(work, "clone", remoteBare, installClone);
  git(installClone, "checkout", "-b", "joel-main");

  // Stand-in updater script: fast-forwards/merges origin/main and writes a clean status file (no npm/systemd in unit test)
  writeFileSync(
    fakeScript,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'DIR="" NAME="" BRANCH="main" REMOTE="origin"',
      'while [ $# -gt 0 ]; do',
      '  case "$1" in',
      '    --dir) DIR="$2"; shift 2 ;;',
      '    --name) NAME="$2"; shift 2 ;;',
      '    --branch) BRANCH="$2"; shift 2 ;;',
      '    --remote) REMOTE="$2"; shift 2 ;;',
      '    *) shift ;;',
      '  esac',
      'done',
      'cd "$DIR"',
      'git fetch --prune "$REMOTE" "$BRANCH"',
      'git -c user.name="OS update" -c user.email="os-update@localhost" merge --no-edit "$REMOTE/$BRANCH"',
      `STATUS_DIR="${statusDir}"`,
      'mkdir -p "$STATUS_DIR"',
      'printf "state=ok\\nat=%s\\nbranch=%s\\ndetail=LIVE\\n" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$BRANCH" > "$STATUS_DIR/$NAME-update.status"',
      "",
    ].join("\n"),
  );
  chmodSync(fakeScript, 0o755);

  const box: Box = await sandbox();
  const srv = await start(box, {
    BWOS_UPDATES_DIR: installClone,
    BWOS_UPDATES_SCRIPT: fakeScript,
    BWOS_UPDATES_BRANCH: "main",
    BWOS_UPDATES_REMOTE: "origin",
    BWOS_UPDATES_UNIT: "joel-os",
    BWOS_STATUS_DIR: statusDir,
    BWOS_UPDATES_NO_SYSTEMD: "1",
  });
  servers.push(srv);

  const owner = { cookie: `bwos=${TOKEN}`, "content-type": "application/json" };
  const agent = { authorization: `Bearer ${AGENT_KEY}` };

  // 1. Agent keys are refused (owner-only)
  assert.equal((await fetch(`${box.base}/os/api/updates`, { headers: agent })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/updates/run`, { method: "POST", headers: agent })).status, 403);

  // 2. Initially up to date on custom branch
  const initial: any = await (await fetch(`${box.base}/os/api/updates`, { headers: owner })).json();
  assert.equal(initial.mode, "pull");
  assert.equal(initial.state, "up_to_date");
  assert.equal(initial.customBranch, true);
  assert.equal(initial.availableCount, 0);
  assert.equal(initial.canUpdate, false);

  // 2b. Looking writes nothing in the install's folder. Git's own status check rewrites .git/index when it may, holding
  // index.lock while it works, and an update's merge that meets that lock stops ("Unable to write index"): beside a
  // status check on a loop, about a quarter of 80 merges did on the VM, none once the check ran with
  // --no-optional-locks. The page asks for status every few seconds while an update runs (a deploy's run of this test
  // on 2026-12-05 ended still "running": its updater had stopped there). A tracked file with a new time and the same
  // words is what makes git want to rewrite the index.
  const indexFile = join(installClone, ".git", "index"), longAgo = new Date("2020-01-01T00:00:00Z");
  utimesSync(join(installClone, "README.md"), longAgo, longAgo);
  const indexWas = readFileSync(indexFile);
  const looked: any = await (await fetch(`${box.base}/os/api/updates`, { headers: owner })).json();
  assert.equal(looked.dirty, false);
  assert.ok(readFileSync(indexFile).equals(indexWas), "a status check leaves the install's git index alone");

  // 3. Publish a new commit upstream, then click "Check for updates" (?fresh=1)
  writeFileSync(join(authorClone, "README.md"), "v2\n");
  git(authorClone, "add", "-A");
  git(authorClone, "commit", "-m", "Add faster project search abc1234");
  git(authorClone, "push", "origin", "main");

  const checked: any = await (await fetch(`${box.base}/os/api/updates?fresh=1`, { headers: owner })).json();
  assert.equal(checked.state, "available");
  assert.equal(checked.availableCount, 1);
  assert.equal(checked.canUpdate, true);
  assert.deepEqual(checked.changes, ["Add faster project search"]); // raw commit hash stripped

  // 4. Dirty tracked edit blocks updates cleanly
  writeFileSync(join(installClone, "README.md"), "unsaved edit\n");
  const dirtyStatus: any = await (await fetch(`${box.base}/os/api/updates`, { headers: owner })).json();
  assert.equal(dirtyStatus.dirty, true);
  assert.equal(dirtyStatus.state, "waiting");
  assert.equal(dirtyStatus.canUpdate, false);
  const dirtyRun = await fetch(`${box.base}/os/api/updates/run`, { method: "POST", headers: owner, body: "{}" });
  assert.equal(dirtyRun.status, 409);

  // Clean the dirty edit, then run Update now
  git(installClone, "checkout", "--", "README.md");
  const runRes = await fetch(`${box.base}/os/api/updates/run`, { method: "POST", headers: owner, body: "{}" });
  assert.equal(runRes.status, 202);

  // Wait for the detached updater to finish, then check status. It takes well under a second on a quiet machine; a
  // deploy runs this beside three other test files and their browsers, so it gets a minute, and what the updater
  // itself wrote goes in the failure (its log is the stand-in script's own output: a throwaway repo, nothing private).
  let finalStatus: any = null;
  for (const until = Date.now() + 60_000; Date.now() < until; ) {
    await new Promise((r) => setTimeout(r, 150));
    finalStatus = await (await fetch(`${box.base}/os/api/updates`, { headers: owner })).json();
    if (!finalStatus.running && finalStatus.state === "up_to_date") break;
  }
  const updaterLog = () => { try { return readFileSync(join(statusDir, "joel-os-update.log"), "utf8").slice(-2000); } catch { return "(no log)"; } };
  assert.equal(finalStatus?.state, "up_to_date", `the updater's log: ${updaterLog()}`);
  assert.equal(finalStatus?.availableCount, 0);
  assert.equal(finalStatus?.lastResult?.state, "ok");
  assert.equal(readFileSync(join(installClone, "README.md"), "utf8"), "v2\n");
});

test("publish-core-release.sh publishes clean history-free snapshots, swaps neutral docs, strips VM ops, and refuses add-on folders", { skip: !existsSync(PUBLISH) && "publish-core-release.sh is stripped from core-release mirrors" }, () => {
  const work = makeTemp("bwos-core-release-test-");
  const sourceBare = join(work, "source.git");
  const devClone = join(work, "dev");
  const targetBare = join(work, "public-core.git");
  const mirrorDir = join(work, "mirror");
  mkdirSync(sourceBare, { recursive: true });
  mkdirSync(devClone, { recursive: true });
  mkdirSync(targetBare, { recursive: true });

  git(sourceBare, "init", "--bare", "-b", "main");
  git(targetBare, "init", "--bare", "-b", "main");
  git(devClone, "init", "-b", "main");
  git(devClone, "remote", "add", "origin", sourceBare);

  // Commit 1: old history with private file later removed (must NEVER appear in targetBare history)
  writeFileSync(join(devClone, "private-ip.txt"), "192.168.50.13\n");
  git(devClone, "add", "-A");
  git(devClone, "commit", "-m", "Old private commit");

  // Commit 2: scrubbed standard OS tree + internal files that must be swapped/stripped on publish
  rmSync(join(devClone, "private-ip.txt"));
  mkdirSync(join(devClone, "addons"), { recursive: true });
  mkdirSync(join(devClone, "docs"), { recursive: true });
  mkdirSync(join(devClone, "deploy", "vm"), { recursive: true });
  mkdirSync(join(devClone, "scripts"), { recursive: true });
  writeFileSync(join(devClone, "addons", "defs.ts"), "export const ADDON_DEFS = [];\n");
  writeFileSync(join(devClone, "AGENTS.md"), "Internal Mira VM 192.168.50.13\n");
  writeFileSync(join(devClone, "README.md"), "Internal README\n");
  writeFileSync(join(devClone, "docs", "CORE-AGENTS.md"), "Neutral self-owned AGENTS\n");
  writeFileSync(join(devClone, "docs", "CORE-README.md"), "Neutral self-owned README\n");
  writeFileSync(join(devClone, "deploy", "vm", "Caddyfile"), "192.168.50.13\n");
  writeFileSync(join(devClone, "bwos.config.json"), "{}\n");
  writeFileSync(join(devClone, "scripts", "deploy-vm.sh"), "#!/bin/sh\n");
  writeFileSync(join(devClone, "app.txt"), "core v1\n");
  git(devClone, "add", "-A");
  git(devClone, "commit", "-m", "Standard core v1");
  git(devClone, "push", "-u", "origin", "main");
  const sha1 = git(devClone, "rev-parse", "HEAD");
  git(sourceBare, "update-ref", "refs/deploy/main-ok", sha1);

  // Publish release #1 (with GIT_DIR set in env to match a bare repo's post-receive hook)
  execFileSync("bash", [PUBLISH, "--source", sourceBare, "--target", targetBare, "--mirror", mirrorDir], {
    encoding: "utf8",
    env: { ...process.env, GIT_DIR: sourceBare, GIT_AUTHOR_EMAIL: "private@example.test", GIT_COMMITTER_NAME: "Operator" },
  });
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "1", "target must start with a single scrubbed snapshot commit");
  assert.equal(git(targetBare, "log", "-1", "--format=%ae %cn"), "release@baselynos.invalid Baselyn OS");
  const allTargetFiles = git(targetBare, "log", "--all", "--name-only", "--pretty=format:");
  assert.ok(!allTargetFiles.includes("private-ip.txt"), "old private history must never enter core-release repo");
  assert.ok(!allTargetFiles.includes("deploy/vm/Caddyfile"), "Mira VM deploy files must be stripped");
  assert.ok(!allTargetFiles.includes("bwos.config.json"), "internal bwos.config.json must be stripped");
  assert.ok(!allTargetFiles.includes("scripts/deploy-vm.sh"), "Mira deploy script must be stripped");
  assert.ok(!allTargetFiles.includes("docs/CORE-AGENTS.md"), "CORE-AGENTS.md should be moved to AGENTS.md");
  assert.equal(git(targetBare, "show", "main:AGENTS.md"), "Neutral self-owned AGENTS");
  assert.equal(git(targetBare, "show", "main:README.md"), "Neutral self-owned README");

  // Commit 3: next standard OS feature -> release #2 appends linearly
  writeFileSync(join(devClone, "app.txt"), "core v2\n");
  git(devClone, "add", "-A");
  git(devClone, "commit", "-m", "Add Settings Updates panel");
  git(devClone, "push", "origin", "main");
  const sha2 = git(devClone, "rev-parse", "HEAD");
  git(sourceBare, "update-ref", "refs/deploy/main-ok", sha2);

  execFileSync("bash", [PUBLISH, "--source", sourceBare, "--target", targetBare, "--mirror", mirrorDir], { encoding: "utf8" });
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "2", "second release should append cleanly");
  assert.equal(git(targetBare, "show", "-s", "--format=%s", "main"), "Add Settings Updates panel");

  // Commit 4: private add-on directory -> script MUST refuse
  mkdirSync(join(devClone, "addons", "secret-business"), { recursive: true });
  writeFileSync(join(devClone, "addons", "secret-business", "index.ts"), "export {};\n");
  git(devClone, "add", "-A");
  git(devClone, "commit", "-m", "Oops add-on");
  git(devClone, "push", "origin", "main");
  const sha3 = git(devClone, "rev-parse", "HEAD");
  git(sourceBare, "update-ref", "refs/deploy/main-ok", sha3);

  assert.throws(() => {
    execFileSync("bash", [PUBLISH, "--source", sourceBare, "--target", targetBare, "--mirror", mirrorDir], { encoding: "utf8", stdio: "pipe" });
  }, "publish-core-release.sh must refuse a ref containing addons/<id>/");
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "2", "failed publish must not advance target");
});

test("publish-core-release.sh strips the house-only paths and refuses a core tree that still has house details", { skip: !existsSync(PUBLISH) && "publish-core-release.sh is stripped from core-release mirrors" }, () => {
  const work = makeTemp("bwos-core-house-test-");
  const sourceBare = join(work, "source.git");
  const devClone = join(work, "dev");
  const targetBare = join(work, "public-core.git");
  const mirrorDir = join(work, "mirror");
  mkdirSync(sourceBare, { recursive: true });
  mkdirSync(devClone, { recursive: true });
  mkdirSync(targetBare, { recursive: true });
  git(sourceBare, "init", "--bare", "-b", "main");
  git(targetBare, "init", "--bare", "-b", "main");
  git(devClone, "init", "-b", "main");
  git(devClone, "remote", "add", "origin", sourceBare);
  const publish = () => execFileSync("bash", [PUBLISH, "--source", sourceBare, "--target", targetBare, "--mirror", mirrorDir], { encoding: "utf8", stdio: "pipe" });
  const commit = (msg: string) => {
    git(devClone, "add", "-A");
    git(devClone, "commit", "-m", msg);
    git(devClone, "push", "-q", "origin", "HEAD:main");
    git(sourceBare, "update-ref", "refs/deploy/main-ok", git(devClone, "rev-parse", "HEAD"));
  };

  for (const d of ["deploy/vm", "deploy/snapshots", "docs", "scripts"]) mkdirSync(join(devClone, d), { recursive: true });
  writeFileSync(join(devClone, "deploy", "vm", "core-house-only"), "# house\ndeploy/vm/\ndeploy/snapshots/   # Robin's\ndocs/HOUSE.md\nscripts/suite.sh\n");
  writeFileSync(join(devClone, "deploy", "vm", "core-leak-patterns"), "# house details\n192\\.168\\.77\\.\nhomebox\n");
  writeFileSync(join(devClone, "deploy", "snapshots", "pull.sh"), "TARGET=homebox@192.168.77.100\n");
  writeFileSync(join(devClone, "docs", "HOUSE.md"), "The GPU box is 192.168.77.8\n");
  writeFileSync(join(devClone, "docs", "GUIDE.md"), "Point it at http://<gpu-box>:8766\n");
  writeFileSync(join(devClone, "scripts", "suite.sh"), "HOST=me@homebox\n");
  writeFileSync(join(devClone, "app.txt"), "core v1\n");
  commit("Core with house files beside it");
  publish();
  const published = git(targetBare, "ls-tree", "-r", "--name-only", "main").split("\n");
  assert.deepEqual(published.sort(), ["app.txt", "docs/GUIDE.md"], "the house-only paths (and the lists in deploy/vm) never reach the core");

  // A house detail in a file the core publishes: refused, the target doesn't move, and the error names only the file.
  writeFileSync(join(devClone, "docs", "GUIDE.md"), "Point it at http://192.168.77.8:8766\n");
  commit("Oops, a home address in a guide");
  let refusal = "";
  assert.throws(() => { try { publish(); } catch (e: any) { refusal = String(e.stderr ?? ""); throw e; } });
  assert.match(refusal, /REFUSED .*house details in: docs\/GUIDE\.md/);
  assert.doesNotMatch(refusal, /192\.168\.77/, "the refusal names the file, never the detail");
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "1", "a refused publish doesn't advance the core");

  // The license names its owner: that one line, word for word, and once.
  const own = "Copyright (c) 2026 Homer of homebox", license = (...more: string[]) => writeFileSync(join(devClone, "LICENSE"), ["MIT License", "", ...more, ""].join("\n"));
  writeFileSync(join(devClone, "docs", "GUIDE.md"), "Safe text");
  writeFileSync(join(devClone, "deploy", "vm", "core-license-line"), `${own}\n`);
  license(own);
  commit("A license");
  publish();
  assert.match(git(targetBare, "show", "main:LICENSE"), /Homer of homebox/);
  for (const [i, more] of [[own, "", "Runs on homebox."], [`${own} and the others at homebox`], [own, "Copyright (c) 2026 The homebox household"], [own, own]].entries()) {
    license(...more);
    commit(`A license that says too much ${i}`);
    assert.throws(publish, /REFUSED .*LICENSE/, more.join(" | "));
  }
  rmSync(join(devClone, "LICENSE"));

  // A binary can disclose a private name in its path even when grep skips its contents.
  writeFileSync(join(devClone, "docs", "GUIDE.md"), "Safe text");
  const image = join(devClone, "homebox.png");
  writeFileSync(image, Buffer.from([0, 1]));
  commit("Add an image");
  assert.throws(publish, /REFUSED/);
  rmSync(image);

  // Fixed with a placeholder: publishes again.
  writeFileSync(join(devClone, "docs", "GUIDE.md"), "Point it at http://<gpu-box>:8766 (or 192.168.50.8 on a test network)\n");
  commit("Guide uses a placeholder again");
  publish();
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "3");

  // The release message reaches every install's Updates screen: a line that names a house detail stays out of it, and a
  // subject that does becomes the plain dated one.
  writeFileSync(join(devClone, "app.txt"), "core v1.1\n");
  commit("Faster start");
  writeFileSync(join(devClone, "app.txt"), "core v1.2\n");
  commit("Merge remote-tracking branch 'private/feature'");
  writeFileSync(join(devClone, "app.txt"), "core v1.3\n");
  commit("Mount the share from homebox");
  publish();
  const msg = git(targetBare, "log", "-1", "--format=%B", "main");
  assert.match(msg, /^Core OS release \(\d{4}-\d{2}-\d{2}\)/, msg);
  assert.match(msg, /- Faster start/, msg);
  assert.doesNotMatch(msg, /homebox|private\/feature/, msg);
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "4");

  // A house-only path that climbs out of the repo is refused before anything is removed.
  writeFileSync(join(devClone, "deploy", "vm", "core-house-only"), "deploy/vm/\n../../etc\n");
  writeFileSync(join(devClone, "app.txt"), "core v2\n");
  commit("Bad house-only path");
  assert.throws(() => publish(), /outside the repo/);
  assert.equal(git(targetBare, "rev-list", "--count", "main"), "4");
});

test("Stable vs Nightly tracks, live progress stages, Changelog endpoint, and promote-stable.sh", async () => {
  const work = makeTemp("bwos-tracks-test-");
  const remoteBare = join(work, "os-core.git");
  const author = join(work, "author");
  const install = join(work, "install");
  const statusDir = join(work, "status");
  mkdirSync(remoteBare, { recursive: true });
  mkdirSync(author, { recursive: true });
  mkdirSync(statusDir, { recursive: true });

  git(remoteBare, "init", "--bare", "-b", "stable");
  git(author, "init", "-b", "stable");
  writeFileSync(join(author, "CHANGELOG.md"), "# Changelog\n\n## 2026-12-05 — Initial Stable\n- First stable release.\n");
  git(author, "add", "-A");
  git(author, "commit", "-m", "Initial stable");
  git(author, "remote", "add", "origin", remoteBare);
  git(author, "push", "-u", "origin", "stable");
  git(author, "push", "origin", "HEAD:refs/heads/nightly");

  // Clone install on its own local branch at the stable commit
  git(work, "clone", "--branch", "stable", remoteBare, install);
  git(install, "checkout", "-b", "joel-os-main");

  // Push a newer Nightly commit with a new CHANGELOG section (stable stays behind!)
  git(author, "checkout", "-b", "nightly");
  writeFileSync(
    join(author, "CHANGELOG.md"),
    "# Changelog\n\n## 2026-12-06 — Nightly Drop\n- Added live update progress bar.\n\n## 2026-12-05 — Initial Stable\n- First stable release.\n",
  );
  git(author, "add", "-A");
  git(author, "commit", "-m", "Nightly live progress bar");
  git(author, "push", "origin", "nightly");

  const box: Box = await sandbox();
  const srv = await start(box, {
    BWOS_UPDATES_DIR: install,
    BWOS_UPDATES_BRANCH: "stable",
    BWOS_UPDATES_REMOTE: "origin",
    BWOS_UPDATES_UNIT: "joel-os",
    BWOS_STATUS_DIR: statusDir,
    BWOS_UPDATES_NO_SYSTEMD: "1",
  });
  servers.push(srv);

  const owner = { cookie: `bwos=${TOKEN}`, "content-type": "application/json" };
  const agent = { authorization: `Bearer ${AGENT_KEY}` };

  // Owner-only guards on new endpoints
  assert.equal((await fetch(`${box.base}/os/api/updates/changelog`, { headers: agent })).status, 403);
  assert.equal((await fetch(`${box.base}/os/api/updates/track`, { method: "PUT", headers: agent, body: JSON.stringify({ track: "nightly" }) })).status, 403);

  // On Stable: up to date (0 pending)
  const onStable: any = await (await fetch(`${box.base}/os/api/updates?fresh=1`, { headers: owner })).json();
  assert.equal(onStable.track, "stable");
  assert.equal(onStable.availableCount, 0);
  assert.deepEqual(onStable.availableTracks, ["stable", "nightly"]);
  // both tracks' places come with it: Nightly has one update this OS (and Stable) doesn't
  assert.equal(onStable.nightlyAhead, 1);
  assert.deepEqual(onStable.tracks.map((t: any) => [t.id, t.waiting]), [["stable", 0], ["nightly", 1]]);
  for (const t of onStable.tracks) assert.ok(Number.isFinite(Date.parse(t.date)), "a track says the day of its newest version");
  assert.doesNotMatch(JSON.stringify(onStable.tracks), /[0-9a-f]{40}/, "never a commit name");

  // Switch to Nightly: immediately detects the pending Nightly release + parsed CHANGELOG section
  const onNightly: any = await (await fetch(`${box.base}/os/api/updates/track`, {
    method: "PUT",
    headers: owner,
    body: JSON.stringify({ track: "nightly" }),
  })).json();
  assert.equal(onNightly.track, "nightly");
  assert.equal(onNightly.availableCount, 1);
  // choosing a track moves nothing by itself: this OS is still short of Nightly by the same one update
  assert.deepEqual(onNightly.tracks, onStable.tracks);
  assert.equal(onNightly.pendingReleases.length, 1);
  assert.equal(onNightly.pendingReleases[0].title, "Nightly Drop");
  assert.equal(onNightly.pendingReleases[0].pending, true);
  assert.deepEqual(onNightly.pendingReleases[0].notes, ["Added live update progress bar."]);

  // Changelog endpoint returns pending Nightly section followed by installed Stable section
  const logPayload: any = await (await fetch(`${box.base}/os/api/updates/changelog`, { headers: owner })).json();
  assert.equal(logPayload.releases.length, 2);
  assert.equal(logPayload.releases[0].title, "Nightly Drop");
  assert.equal(logPayload.releases[0].pending, true);
  assert.equal(logPayload.releases[1].title, "Initial Stable");

  // Live updating step progress is read from update.status
  writeFileSync(
    join(statusDir, "joel-os-update.status"),
    `state=running\nat=${new Date().toISOString()}\nbranch=joel-os-main\nstep=building\npct=80\ndetail=Building the new interface\n`,
  );
  const runningState: any = await (await fetch(`${box.base}/os/api/updates`, { headers: owner })).json();
  assert.equal(runningState.running, true);
  assert.equal(runningState.state, "running");
  assert.deepEqual(runningState.progress, { step: "building", label: "Building the new interface…", percent: 80 });

  // on the newest Nightly, then back to Stable: this OS is ahead of Stable, and nothing is offered
  rmSync(join(statusDir, "joel-os-update.status"));
  git(install, "merge", "--ff-only", "origin/nightly");
  const back: any = await (await fetch(`${box.base}/os/api/updates/track`, { method: "PUT", headers: owner, body: JSON.stringify({ track: "stable" }) })).json();
  assert.equal(back.availableCount, 0);
  assert.equal(back.nightlyAhead, 1);
  assert.deepEqual(back.tracks.map((t: any) => [t.id, t.waiting]), [["stable", 0], ["nightly", 0]]);

  // promote-stable.sh fast-forwards stable to nightly and tags it
  if (existsSync(PROMOTE)) {
    execFileSync("bash", [PROMOTE, "--target", remoteBare], {
      encoding: "utf8", env: { ...process.env, GIT_COMMITTER_NAME: "Operator", GIT_COMMITTER_EMAIL: "private@example.test" },
    });
    assert.equal(git(remoteBare, "rev-parse", "stable"), git(remoteBare, "rev-parse", "nightly"));
    const tags = git(remoteBare, "tag", "--list", "v*");
    assert.ok(tags.length > 0, "promote-stable.sh should create a dated vYYYY.MM.DD tag");
    assert.equal(git(remoteBare, "for-each-ref", "--format=%(taggername) %(taggeremail)", "refs/tags"), "Baselyn OS <release@baselynos.invalid>");
    const level: any = await (await fetch(`${box.base}/os/api/updates?fresh=1`, { headers: owner })).json();
    assert.equal(level.nightlyAhead, 0);
  }
  // a source with one track has nothing to compare: no places, so no map
  git(remoteBare, "symbolic-ref", "HEAD", "refs/heads/stable");
  git(remoteBare, "branch", "-D", "nightly");
  const single: any = await (await fetch(`${box.base}/os/api/updates?fresh=1`, { headers: owner })).json();
  assert.deepEqual([single.availableTracks, single.tracks, single.nightlyAhead], [["stable"], [], 0]);
  {
  }
});
