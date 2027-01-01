// deploy/template/auto-update.sh: an OS that pulls its own updates, kept up to date by a timer. git and the script are
// real; update.sh is a stand-in beside a copy of the script (the real one has test/follower-update.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const SCRIPT = join(import.meta.dirname, "..", "deploy", "template", "auto-update.sh");
type Box = { home: string; os: string; work: string; data: string; tools: string };

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const short = (cwd: string, ref = "HEAD") => git(cwd, "rev-parse", "--short=7", ref);
function release(b: Box, track: "stable" | "nightly", text: string) {
  git(b.work, "switch", "-q", track);
  writeFileSync(join(b.work, "app.txt"), text); git(b.work, "add", "-A"); git(b.work, "commit", "-q", "-m", text);
  git(b.work, "push", "-q", "origin", track);
  return short(b.work);
}

/** A core with a stable and a nightly, and an OS on a branch of its own that has both. */
function box(): Box {
  const root = mkdtempSync(join(tmpdir(), "bwos-auto-update-"));
  const b: Box = { home: join(root, "home"), os: join(root, "home", "os"), work: join(root, "work"), data: join(root, "data"), tools: join(root, "tools") };
  for (const d of [b.home, b.data, b.tools]) mkdirSync(d, { recursive: true });
  copyFileSync(SCRIPT, join(b.tools, "auto-update.sh"));
  writeFileSync(join(b.tools, "update.sh"), `#!/bin/bash\necho "$*" >> "$HOME/updates"\n`); chmodSync(join(b.tools, "update.sh"), 0o755);
  git(root, "init", "-q", "--bare", "core.git"); git(root, "clone", "-q", "core.git", b.work);
  writeFileSync(join(b.work, "app.txt"), "start"); git(b.work, "add", "-A"); git(b.work, "commit", "-q", "-m", "start");
  git(b.work, "branch", "stable"); git(b.work, "branch", "nightly"); git(b.work, "push", "-q", "origin", "stable", "nightly");
  git(root, "clone", "-q", "-b", "stable", "core.git", b.os); git(b.os, "switch", "-q", "-c", "harbor-os");
  return b;
}
function look(b: Box, ...more: string[]) {
  const r = spawnSync("bash", [join(b.tools, "auto-update.sh"), "--dir", b.os, "--name", "testos", "--data", b.data, ...more],
    { encoding: "utf8", env: { PATH: process.env.PATH, HOME: b.home } });
  const file = join(b.home, ".cache", "testos-auto-update.seen");
  const seen = existsSync(file) ? Object.fromEntries(readFileSync(file, "utf8").trim().split("\n").map(l => l.split("="))) : null;
  return { code: r.status, out: r.stdout + r.stderr, seen };
}
const updates = (b: Box) => existsSync(join(b.home, "updates")) ? readFileSync(join(b.home, "updates"), "utf8").trim().split("\n") : [];
const choose = (b: Box, track: string) => writeFileSync(join(b.data, "updates.json"), JSON.stringify({ track }, null, 2));
const lastRun = (b: Box, state: string, core: string, head: string) =>
  writeFileSync(join(b.home, ".cache", "testos-update.status"), `state=${state}\nbranch=harbor-os\nhead=${head}\ncore=${core}\nwas=${head}\ndetail=why it stopped\n`);

test("nothing new: it looks, says so, and runs no update", () => {
  const b = box();
  const r = look(b);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(updates(b), []);
  assert.equal(r.seen?.result, "current"); assert.equal(r.seen?.track, "nightly");
});

test("something new on the track: update.sh is run for this OS, on that track", () => {
  const b = box();
  const core = release(b, "nightly", "new");
  const r = look(b);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(updates(b), [`--dir ${b.os} --name testos --remote origin --branch nightly`]);
  assert.equal(r.seen?.result, "started"); assert.equal(r.seen?.core, core);
});

test("the owner's own choice in Settings decides the track; anything else in that file doesn't", () => {
  const b = box();
  release(b, "nightly", "new");
  choose(b, "stable");
  assert.equal(look(b).seen?.track, "stable");
  assert.deepEqual(updates(b), [], "stable has nothing new");
  choose(b, "main");
  assert.equal(look(b).seen?.track, "nightly");
  release(b, "stable", "promoted");
  choose(b, "stable");
  assert.equal(look(b).seen?.result, "started");
  assert.match(updates(b).at(-1)!, /--branch stable$/);
});

test("a version that failed or collided isn't tried again on every tick; the next one is", () => {
  for (const state of ["failed", "broken", "conflict"]) {
    const b = box();
    const bad = release(b, "nightly", "bad");
    look(b);
    lastRun(b, state, bad, short(b.os));
    const r = look(b);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.seen?.result, "held", state);
    assert.match(r.out, /why it stopped/);
    assert.equal(updates(b).length, 1, "only the first try");
    release(b, "nightly", "fixed");
    assert.equal(look(b).seen?.result, "started");
    assert.equal(updates(b).length, 2);
  }
});

test("a collision someone has merged by hand is tried again, and so is an update that had to wait", () => {
  const b = box();
  const core = release(b, "nightly", "new");
  look(b);
  lastRun(b, "conflict", core, short(b.os));
  git(b.os, "commit", "-q", "--allow-empty", "-m", "made room for it");
  assert.equal(look(b).seen?.result, "started");
  lastRun(b, "waiting", core, short(b.os));
  assert.equal(look(b).seen?.result, "started");
  assert.equal(updates(b).length, 3);
});

test("a core it can't reach, or a track that isn't there, changes nothing and doesn't count as a look", () => {
  const b = box();
  const r = look(b, "--branch", "weekly");
  assert.equal(r.code, 1); assert.match(r.out, /no weekly on origin/); assert.equal(r.seen, null);
  git(b.os, "remote", "set-url", "origin", join(b.home, "gone.git"));
  const off = look(b);
  assert.equal(off.code, 1); assert.match(off.out, /couldn't reach origin/); assert.equal(off.seen, null);
  assert.deepEqual(updates(b), []);
});
