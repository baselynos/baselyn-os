// Catalog add-ons across core updates (deploy/template/update.sh with server/catalog-cli.ts, and server/updates.ts):
//   - an update keeps the installed add-ons: their lines in the add-on lists aren't "unsaved changes", the new core is
//     checked with them in a throwaway copy first, and they're wired in again after the merge (main or a branch)
//   - a core update that would break an add-on (its code no longer loads, or no longer type-checks), or that ships an
//     add-on of its own under an installed one's name, is refused before anything changes, named in the status
//     (addon=<id>, check=addon|collision): same commit, same interface, no restart, still wired
//   - a check that can't finish (the release broken on its own, a staging folder that isn't private) refuses the update
//     too (check=inconclusive): fail closed, nothing changed
//   - the lock catalog changes take (an exclusive lock the operating system holds for its process), and a catalog change
//     still pending, stop an update with nothing touched (check=busy); a holder that died holds nothing
//   - the exact commit fetched is what's checked and merged (never the branch name, which can move meanwhile); a merge
//     git can't work out beforehand stops the update before anything changes; a merge that doesn't come out as checked
//     is put back; add-ons that can't be wired into the new core put the update back
//   - the health check asks an IPv6 address in brackets
//   - a restart that fails outright puts the previous version back, like one that comes up unhealthy
//   - someone's own edits to a list still stop an update, as before, staged in git's index or not
//   - Settings → Updates lists the add-ons it keeps, doesn't count their wiring as unsaved, names the add-on that
//     stopped an update in plain words, and won't start one while a catalog change holds the lock
//   - an add-on a catalog template (setup recipe) installed is kept the same way: on the list, checked, wired again
// The core here is a small git repo with the real catalog-cli/catalog-addons/catalog-txn/child-env/sync-addons files;
// npm, npx, systemctl, journalctl, curl and sleep are stand-ins (as in follower-update.test.ts); git and node are real.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { spawn } from "node:child_process";
import { hashFolder, listPath, readAddonList, writeAddonListFile } from "../server/catalog-addons.ts";
import { computeBundleSha256, computeTemplateSha256 } from "../server/catalog.ts";
import { changeLockHeld } from "../server/catalog-txn.ts";
import { planAddons } from "../scripts/sync-addons.mjs";
import { client, configure, TOKEN, sandbox, start, stop } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const SCRIPT = join(REPO, "deploy", "template", "update.sh");
const temps: string[] = [];
const servers: ChildProcess[] = [];
after(async () => {
  for (const s of servers) await stop(s);
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// The stand-ins. A tree with BREAKS_BUILD fails tsc; one with BREAKS_HELLO fails tsc in hello's file when hello is
// there; vite writes the commit it built (or "staged" in a staged copy, which isn't a git clone).
const STUBS: Record<string, string> = {
  npm: `echo "npm $*" >> "$HOME/calls"; true`,
  npx: `echo "npx $*" >> "$HOME/calls"
case "$1" in
  tsc)
    [ -e BREAKS_BUILD ] && { echo "src/core.ts(1,1): error TS1005: ';' expected."; exit 2; }
    if [ -e BREAKS_HELLO ] && [ -d addons/hello ]; then echo "addons/hello/addon.ts(1,10): error TS2305: Module '../../lib/greet.ts' has no exported member 'greet'."; exit 2; fi
    true ;;
  vite) out=dist; while [ $# -gt 0 ]; do [ "$1" = --outDir ] && out="$2"; shift; done; mkdir -p "$out"; git rev-parse --short HEAD > "$out/index.html" 2>/dev/null || echo staged > "$out/index.html" ;;
esac`,
  systemctl: `S="$HOME/unit-state"
case "$*" in
  *" cat "*) exit 0 ;;
  *restart*)
    if [ -e "$HOME/fail-restart" ]; then rm -f "$HOME/fail-restart"; echo "restart refused $(git -C "$OSDIR" rev-parse --short HEAD)" >> "$HOME/calls"; echo failed > "$S"; exit 1; fi
    echo "restart $(git -C "$OSDIR" rev-parse --short HEAD)" >> "$HOME/calls"; echo active > "$S" ;;
  *"show -p ActiveState"*) cat "$S" ;;
  *is-active*) [ "$(cat "$S")" = active ] ;;
esac`,
  journalctl: `[ "$(cat "$HOME/unit-state")" = active ] && echo "Test OS server on http://$(cat "$HOME/listen" 2>/dev/null || echo 0.0.0.0):4100"; true`,
  curl: `for a in "$@"; do case "$a" in http*) echo "$a" >> "$HOME/curls" ;; esac; done; echo 200`,
  sleep: `true`,
};

// the core's own add-on lists as main keeps them: empty, as the sync script writes them for an addons/ folder with no
// add-on in it (never this checkout's own lists, which name a branch's built-in add-ons on a branch that carries some)
const LISTS: Record<string, string> = (() => {
  const empty = mkdtempSync(join(tmpdir(), "bwos-empty-lists-"));
  try {
    mkdirSync(join(empty, "addons"));
    return planAddons(empty).files;
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
})();
const REAL = ["server/catalog-cli.ts", "server/catalog-addons.ts", "server/catalog-txn.ts", "server/child-env.ts", "scripts/sync-addons.mjs"];

type Box = { root: string; home: string; origin: string; os: string; work: string };

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function commit(dir: string, files: Record<string, string | null>, msg: string) {
  for (const [f, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, f));
    else { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); }
  }
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", msg);
  return git(dir, "rev-parse", "--short", "HEAD");
}

/** The core (origin, with the real catalog files), its author's clone, and an OS's clone with a built UI, "running",
 *  with the hello add-on installed from the catalog (or not yet, `withHello` false). */
function box(branch: string | null = null, withHello = true): Box {
  const root = mkdtempSync(join(tmpdir(), "bwos-catalog-update-"));
  temps.push(root);
  const b: Box = { root, home: join(root, "home"), origin: join(root, "origin.git"), os: join(root, "home", "os"), work: join(root, "work") };
  // a home of its own, private (700) as a real one is, whatever the umask (Ubuntu's 002 would leave it group-writable)
  mkdirSync(join(b.home, "bin"), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, "tmp"));
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(b.home, "bin", name), `#!/bin/bash\n${body}\n`); chmodSync(join(b.home, "bin", name), 0o755);
  }
  writeFileSync(join(b.home, "unit-state"), "active");
  git(root, "init", "-q", "--bare", b.origin);
  git(root, "clone", "-q", b.origin, b.work);
  const files: Record<string, string> = {
    "package.json": "{}\n", "package-lock.json": "{\"v\":1}\n", "app.txt": "one\n",
    ".gitignore": "dist*\n/addons/.catalog.json\n/.bwos-change.lock\n/.bwos-change.lock-journal\n",
    "lib/greet.ts": "export const greet = () => 'hi';\n",
    ...Object.fromEntries(Object.entries(LISTS).map(([f, body]) => [`addons/${f}`, body])),
  };
  for (const f of REAL) files[f] = readFileSync(join(REPO, f), "utf8");
  commit(b.work, files, "start");
  git(b.work, "push", "-q", "origin", "main");
  git(root, "clone", "-q", b.origin, b.os);
  if (branch) { git(b.os, "switch", "-q", "-c", branch); commit(b.os, { "mine.txt": "my own work\n" }, "my own work"); }
  mkdirSync(join(b.os, "dist")); writeFileSync(join(b.os, "dist", "index.html"), "old");
  if (withHello) installHello(b.os);
  return b;
}

/** hello as the catalog installs it: its folder (ignoring itself), the list of catalog add-ons, and the wiring. */
function installHello(os: string) {
  const dir = join(os, "addons", "hello");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "addon.json"), JSON.stringify({ id: "hello", name: "Hello Starter", version: "1.0.0", description: "Says hi.", installedBy: "catalog", entry: { defs: "addon.ts", client: "client.ts", server: "server.ts" } }));
  writeFileSync(join(dir, "addon.ts"), "import { greet } from '../../lib/greet.ts';\nexport default { id: 'hello', hi: greet() };\n");
  writeFileSync(join(dir, "client.ts"), "export default { id: 'hello' };\n");
  writeFileSync(join(dir, "server.ts"), "export default { id: 'hello', mount() {} };\n");
  writeFileSync(join(dir, ".gitignore"), "*\n");
  writeAddonListFile(listPath(os), { version: 1, addons: [{ id: "hello", name: "Hello Starter", version: "1.0.0", commit: "a".repeat(40), sha256: "b".repeat(64), source: "Official Bruce Works catalog", installedAt: "2026-12-08T00:00:00Z", files: hashFolder(dir) }] });
  execFileSync(process.execPath, ["scripts/sync-addons.mjs"], { cwd: os, stdio: "ignore" });
}

function run(b: Box) {
  const r = spawnSync("bash", [SCRIPT, "--dir", b.os, "--name", "testos"], {
    encoding: "utf8",
    env: { PATH: `${join(b.home, "bin")}:${process.env.PATH}`, HOME: b.home, OSDIR: b.os, TMPDIR: join(b.root, "tmp") },
    timeout: 120_000,
  });
  const status = Object.fromEntries(readFileSync(join(b.home, ".cache", "testos-update.status"), "utf8")
    .trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { code: r.status, out: r.stdout + r.stderr, status };
}
const head = (b: Box) => git(b.os, "rev-parse", "--short", "HEAD");
const ui = (b: Box) => readFileSync(join(b.os, "dist", "index.html"), "utf8").trim();
const calls = (b: Box) => (existsSync(join(b.home, "calls")) ? readFileSync(join(b.home, "calls"), "utf8") : "");
const wired = (b: Box) => readFileSync(join(b.os, "addons", "defs.ts"), "utf8").includes("./hello/addon.ts")
  && readFileSync(join(b.os, "addons", "client.ts"), "utf8").includes("./hello/client.ts")
  && readFileSync(join(b.os, "addons", "server.ts"), "utf8").includes("./hello/server.ts");
const kept = (b: Box) => Object.fromEntries(["addon.json", "addon.ts", "client.ts", "server.ts", ".gitignore", "../.catalog.json"]
  .map((f) => [f, readFileSync(join(b.os, "addons", "hello", f), "utf8")]));
/** what git sees as changed or new (hello's folder and the list of catalog add-ons ignore themselves) */
const changed = (b: Box) => [...git(b.os, "diff", "--name-only").split("\n"), ...git(b.os, "ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean).sort();
/** no staged copy left in the private staging folder (~/.cache/<name>-catalog-stage), and none ever in the shared temp */
const noStages = (b: Box) => {
  const parent = join(b.home, ".cache", "testos-catalog-stage");
  const left = existsSync(parent) ? execFileSync("ls", ["-A", parent], { encoding: "utf8" }).trim() : "";
  return left === "" && execFileSync("ls", ["-A", join(b.root, "tmp")], { encoding: "utf8" }).trim() === "";
};

test("a core update keeps a catalog add-on: checked with the new core in a throwaway copy, merged, wired again, live", () => {
  const b = box();
  const before = kept(b);
  assert.deepEqual(changed(b), ["addons/client.ts", "addons/defs.ts", "addons/server.ts"], "the wiring is all git sees");
  const core = commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.equal(head(b), core);
  assert.equal(ui(b), core);
  assert.deepEqual([r.status.state, r.status.detail, r.status.addon], ["ok", `LIVE ${core}`, undefined]);
  // the add-on was checked against the new core before the merge: a typecheck, a build and a smoke run in a staged copy
  assert.match(r.out, /== Checking the catalog add-ons against/);
  assert.match(calls(b), /npx vite build --logLevel error --outDir dist --emptyOutDir/);
  assert.ok(existsSync(join(b.home, ".cache", "testos-catalog-stage")), "staged in the user's own private folder");
  assert.equal(statSync(join(b.home, ".cache", "testos-catalog-stage")).mode & 0o777, 0o700);
  assert.equal(statSync(join(b.home, ".cache")).mode & 0o777, 0o700, "update.sh makes ~/.cache private (whatever the umask)");
  assert.ok(noStages(b), "the staged copy is thrown away");
  assert.equal(changeLockHeld(b.os), false, "the change lock is let go");
  // kept and wired again, untouched
  assert.ok(wired(b), "hello is wired into the new core's lists");
  assert.deepEqual(kept(b), before);
  assert.deepEqual(changed(b), ["addons/client.ts", "addons/defs.ts", "addons/server.ts"]);
  assert.equal(run(b).status.detail, "up to date");
  assert.ok(wired(b));
});

test("on a branch of its own, the core's main is merged in with the catalog add-on checked and kept", () => {
  const b = box("harbor");
  const before = kept(b);
  const core = commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.equal(git(b.os, "branch", "--show-current"), "harbor");
  assert.equal(readFileSync(join(b.os, "app.txt"), "utf8"), "two\n");
  assert.equal(readFileSync(join(b.os, "mine.txt"), "utf8"), "my own work\n");
  assert.match(git(b.os, "log", "-1", "--format=%s"), new RegExp(`^Merge the core's main \\(${core}\\) into harbor$`));
  assert.match(r.out, /== Checking the catalog add-ons against/);
  assert.ok(wired(b));
  assert.deepEqual(kept(b), before);
  assert.equal(r.status.state, "ok");
});

test("a core update that breaks a catalog add-on is refused before anything changes, and names it", () => {
  // the new core takes away a file hello imports: hello doesn't load in the staged copy
  const b = box();
  const before = kept(b);
  const was = head(b);
  commit(b.work, { "lib/greet.ts": null, "app.txt": "two\n" }, "core drops greet"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.status.state, "failed");
  assert.equal(r.status.addon, "hello");
  assert.match(r.status.detail, new RegExp(`doesn't work with the installed add-on hello; nothing was changed, still ${was}`));
  assert.equal(head(b), was, "the same commit");
  assert.equal(ui(b), "old", "the same interface");
  assert.doesNotMatch(calls(b), /restart|--outDir dist\.next|npm ci/, "no build, no packages, no restart");
  assert.ok(existsSync(join(b.os, "lib", "greet.ts")));
  assert.ok(wired(b), "still wired");
  assert.deepEqual(kept(b), before);
  assert.ok(noStages(b));

  // the new core no longer type-checks with hello (the compiler points at hello's file)
  const b2 = box();
  const was2 = head(b2);
  commit(b2.work, { BREAKS_HELLO: "x\n" }, "core changes greet's shape"); git(b2.work, "push", "-q");
  const r2 = run(b2);
  assert.equal(r2.code, 1, r2.out);
  assert.deepEqual([r2.status.state, r2.status.addon], ["failed", "hello"]);
  assert.equal(head(b2), was2);
  assert.ok(wired(b2));
  assert.match(r2.out, /step=typecheck/);
});

test("a check that can't finish refuses the update before anything changes (fail closed), wiring kept", () => {
  // the release is broken on its own: the check can't say whether the add-on works with it
  const b = box();
  const was = head(b);
  commit(b.work, { BREAKS_BUILD: "x\n" }, "broken core"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual([r.status.state, r.status.check, r.status.step, r.status.addon], ["failed", "inconclusive", "checking", undefined]);
  assert.match(r.status.detail, new RegExp(`couldn't be checked against the core's [0-9a-f]+; nothing was changed, still ${was}`));
  assert.equal(head(b), was, "never merged");
  assert.equal(ui(b), "old");
  assert.doesNotMatch(calls(b), /restart|--outDir dist\.next|npm ci/, "no build, no packages, no restart");
  assert.ok(wired(b), "still wired");
  assert.deepEqual(changed(b), ["addons/client.ts", "addons/defs.ts", "addons/server.ts"]);
  assert.ok(noStages(b));

  // the staging folder's parent isn't private (anyone can write to it): refused, never staged there
  const b2 = box();
  const was2 = head(b2);
  mkdirSync(join(b2.home, ".cache"), { recursive: true });
  chmodSync(join(b2.home, ".cache"), 0o777);
  commit(b2.work, { "app.txt": "two\n" }, "core change"); git(b2.work, "push", "-q");
  const r2 = run(b2);
  chmodSync(join(b2.home, ".cache"), 0o755);
  assert.equal(r2.code, 1, r2.out);
  assert.deepEqual([r2.status.state, r2.status.check], ["failed", "inconclusive"]);
  assert.equal(head(b2), was2);
  assert.ok(!existsSync(join(b2.home, ".cache", "testos-catalog-stage")), "nothing staged in a shared folder");
});

test("a core update that ships its own add-on under an installed add-on's name is refused, naming it", () => {
  const b = box();
  const before = kept(b);
  const was = head(b);
  commit(b.work, {
    "addons/hello/addon.json": JSON.stringify({ id: "hello", name: "Core Hello", version: "9.0.0", description: "The core's own." }),
    "addons/hello/addon.ts": "export default { id: 'hello' };\n",
    "app.txt": "two\n",
  }, "core ships hello"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual([r.status.state, r.status.addon, r.status.check], ["failed", "hello", "collision"]);
  assert.match(r.status.detail, new RegExp(`ships its own add-on named like the installed add-on hello; nothing was changed, still ${was}`));
  assert.equal(head(b), was);
  assert.equal(ui(b), "old");
  assert.equal(calls(b), "", "nothing checked, built or restarted");
  assert.deepEqual(kept(b), before, "the installed add-on is untouched");
  assert.ok(wired(b));
});

/** A process holding the OS's change lock (as a server making a catalog change does) until it's killed. */
async function lockHolder(os: string) {
  const code = `import { takeChangeLock } from ${JSON.stringify(join(REPO, "server", "catalog-txn.ts"))};
console.log(takeChangeLock(${JSON.stringify(os)}) ? "held" : "busy");
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  assert.equal(await new Promise<string>((ok) => child.stdout!.once("data", (b) => ok(String(b).trim()))), "held");
  return {
    child,
    kill: async () => { child.kill("SIGKILL"); await new Promise((ok) => child.once("exit", ok)); },
  };
}

test("a catalog change holding the lock, or still pending, stops an update with nothing touched; a holder that died holds nothing", async () => {
  const b = box();
  const was = head(b);
  commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  // a catalog change is being made (its server holds the lock)
  const holder = await lockHolder(b.os);
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual([r.status.state, r.status.check], ["waiting", "busy"]);
  assert.equal(head(b), was);
  assert.equal(calls(b), "");
  assert.ok(wired(b));
  assert.equal(changeLockHeld(b.os), true, "the catalog's lock is left alone");
  // its holder killed outright: the operating system let go of the lock, nothing stale is left to take over...
  await holder.kill();
  // ...but a catalog change still waiting on its check (the pending marker) stops it
  writeFileSync(join(b.os, ".bwos-catalog-pending"), "20261208000000-deadbeef\n");
  const r2 = run(b);
  assert.deepEqual([r2.status.state, r2.status.check], ["waiting", "busy"]);
  assert.equal(head(b), was);
  assert.equal(changeLockHeld(b.os), false, "its own lock is let go on the way out");
  rmSync(join(b.os, ".bwos-catalog-pending"));
  const r3 = run(b);
  assert.equal(r3.code, 0, r3.out);
  assert.equal(r3.status.state, "ok");
  assert.notEqual(head(b), was);
  assert.equal(changeLockHeld(b.os), false);
  assert.deepEqual(readdirSync(join(b.home, ".cache")).filter((n) => n.includes("change-lock")), [], "the helper's reply file is gone");

  // update.sh holds the lock for its whole run: a catalog change can't start meanwhile, and it's free the moment the
  // update ends (the script killed outright included: its helper lets go once its input closes)
  const b2 = box();
  commit(b2.work, { "app.txt": "three\n" }, "core change"); git(b2.work, "push", "-q");
  writeFileSync(join(b2.home, "bin", "npm"), `#!/bin/bash\necho "npm $*" >> "$HOME/calls"\nnode -e 'import("${join(REPO, "server", "catalog-txn.ts")}").then((m) => require("fs").writeFileSync(process.env.HOME + "/held-during", String(m.changeLockHeld(process.env.OSDIR))))'\n`);
  const r4 = run(b2);
  assert.equal(r4.code, 0, r4.out);
  assert.equal(readFileSync(join(b2.home, "held-during"), "utf8"), "true", "held while it builds");
  assert.equal(changeLockHeld(b2.os), false);
});

test("a restart that fails outright puts the previous version back and restarts on it", () => {
  const b = box();
  const was = head(b);
  const core = commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  writeFileSync(join(b.home, "fail-restart"), "once");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.status.state, "failed");
  assert.match(r.status.detail, new RegExp(`${core} didn't start; back on ${was} and running`));
  assert.equal(head(b), was, "the code is put back");
  assert.equal(ui(b), "old", "and the interface");
  assert.match(calls(b), new RegExp(`restart refused ${core}[\\s\\S]*restart ${was}`), "restarted on the previous version");
  assert.ok(wired(b));
  assert.equal(changeLockHeld(b.os), false);
});

test("someone's own edits to an add-on list still stop an update with nothing touched", () => {
  const b = box();
  const was = head(b);
  writeFileSync(join(b.os, "addons", "ui.ts"), LISTS["ui.ts"] + "// my own line\n");
  commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1);
  assert.equal(r.status.state, "waiting");
  assert.equal(head(b), was);
  assert.ok(readFileSync(join(b.os, "addons", "ui.ts"), "utf8").includes("// my own line"));
  assert.ok(wired(b));
  assert.equal(calls(b), "");
});

test("Settings → Updates keeps the add-ons off the unsaved list, lists them, and names one that stopped an update", async () => {
  const b = box("joel-main");
  const statusDir = join(b.root, "status");
  mkdirSync(statusDir);
  const fake = join(b.root, "fake-update.sh");
  writeFileSync(fake, "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(fake, 0o755);
  const sb = await sandbox();
  const srv = await start(sb, {
    BWOS_UPDATES_DIR: b.os, BWOS_UPDATES_SCRIPT: fake, BWOS_UPDATES_BRANCH: "main", BWOS_UPDATES_REMOTE: "origin",
    BWOS_UPDATES_UNIT: "joel-os", BWOS_STATUS_DIR: statusDir, BWOS_UPDATES_NO_SYSTEMD: "1",
  });
  servers.push(srv);
  const get = async () => (await fetch(`${sb.base}/os/api/updates`, { headers: { cookie: `bwos=${TOKEN}` } })).json() as Promise<any>;

  // hello's wiring isn't "unsaved changes"
  const s1 = await get();
  assert.equal(s1.dirty, false);
  assert.deepEqual(s1.addons, [{ name: "Hello Starter", problem: null }]);

  // an update isn't started while a catalog change holds the lock
  const holder = await lockHolder(b.os);
  const busy = await client(sb).post("/os/api/updates/run");
  assert.equal(busy.status, 409);
  assert.equal(busy.data.error, "An add-on change is being made right now. Try the update again in a minute.");
  assert.equal(busy.data.plain, true, "the server marks its own words as plain");
  await holder.kill();

  // an add-on stopped the last update: said in plain words, with its name
  writeFileSync(join(statusDir, "joel-os-update.status"), "state=failed\nat=2026-12-08T00:00:00Z\nbranch=joel-main\naddon=hello\ndetail=the core's 1234567 doesn't work with the installed add-on hello; nothing was changed, still 7654321\n");
  const s2 = await get();
  assert.equal(s2.lastResult.state, "failed");
  assert.equal(s2.lastResult.message, "The last update was stopped before it changed anything, because it doesn't work with your add-on Hello Starter. Your OS and its add-ons are as they were.");
  assert.doesNotMatch(s2.lastResult.message, /[0-9a-f]{7}/);
  // the update ships its own add-on under that name
  writeFileSync(join(statusDir, "joel-os-update.status"), "state=failed\nat=2026-12-08T00:00:00Z\nbranch=joel-main\naddon=hello\ncheck=collision\ndetail=the core's 1234567 ships its own add-on named like the installed add-on hello; nothing was changed, still 7654321\n");
  assert.equal((await get()).lastResult.message, "The last update was stopped before it changed anything, because it brings its own add-on with the same name as your add-on Hello Starter. Your OS and its add-ons are as they were.");
  // the check couldn't finish
  writeFileSync(join(statusDir, "joel-os-update.status"), "state=failed\nat=2026-12-08T00:00:00Z\nbranch=joel-main\ncheck=inconclusive\nstep=checking\ndetail=the catalog add-ons couldn't be checked against the core's 1234567; nothing was changed, still 7654321\n");
  assert.equal((await get()).lastResult.message, "The last update was stopped before it changed anything, because your add-ons couldn't be checked against it. Your OS and its add-ons are as they were.");
  // a catalog change was being made
  writeFileSync(join(statusDir, "joel-os-update.status"), "state=waiting\nat=2026-12-08T00:00:00Z\nbranch=joel-main\ncheck=busy\ndetail=an add-on change was being made; nothing was touched\n");
  assert.equal((await get()).lastResult.message, "The last update waited because an add-on change was being made at the same time. Nothing was changed. Try the update again in a minute.");

  // the add-on's files changed by hand: shown as a problem
  writeFileSync(join(b.os, "addons", "hello", "server.ts"), "export default { id: 'hello', mount() { /* mine */ } };\n");
  assert.deepEqual((await get()).addons, [{ name: "Hello Starter", problem: "Hello Starter's files were changed after it was installed." }]);

  // someone's own edit to a list is unsaved work, as before
  writeFileSync(join(b.os, "addons", "ui.ts"), LISTS["ui.ts"] + "// my own line\n");
  const s3 = await get();
  assert.equal(s3.dirty, true);
  assert.equal(s3.canUpdate, false);
  // an edit staged in git's index is someone's work too, even with the file on disk back to the wiring ("MM")
  git(b.os, "add", "addons/ui.ts");
  writeFileSync(join(b.os, "addons", "ui.ts"), LISTS["ui.ts"] + "// my own line, changed again\n");
  assert.equal(git(b.os, "status", "--porcelain", "--", "addons/ui.ts"), "MM addons/ui.ts");
  assert.equal((await get()).dirty, true);
  writeFileSync(join(b.os, "addons", "ui.ts"), LISTS["ui.ts"]);
  assert.equal(git(b.os, "status", "--porcelain", "--", "addons/ui.ts"), "MM addons/ui.ts");
  assert.equal((await get()).dirty, true, "staged MM addons/ui.ts is dirty");
  const changes = spawnSync(process.execPath, ["server/catalog-cli.ts", "changes", "--dir", b.os], { cwd: b.os, encoding: "utf8" });
  assert.equal(changes.stdout.trim(), "other", "and update.sh won't park it as wiring");
  git(b.os, "reset", "-q", "--", "addons/ui.ts");
  // and so is an edit to any other file
  writeFileSync(join(b.os, "addons", "ui.ts"), LISTS["ui.ts"]);
  assert.equal((await get()).dirty, false);
  copyFileSync(join(b.os, "app.txt"), join(b.os, "app.txt.bak"));
  writeFileSync(join(b.os, "app.txt"), "edited\n");
  assert.equal((await get()).dirty, true);
});

/** A stand-in for git that runs the real one, except: merge-tree fails as an old git does ($HOME/git-merge-tree-fails),
 *  or a merge comes out other than the merge-tree said ($HOME/git-merge-taints: something changed it after). */
function gitStandIn(b: Box) {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(join(b.home, "bin", "git"), `#!/bin/bash
sub="" i=1
while [ $i -le $# ]; do
  a="\${!i}"
  case "$a" in -c|-C) i=$((i + 2)) ;; *) sub="$a"; break ;; esac
done
if [ "$sub" = merge-tree ] && [ -e "$HOME/git-merge-tree-fails" ]; then echo "usage: git merge-tree [--write-tree]" >&2; exit 129; fi
${real} "$@"; code=$?
if [ "$sub" = merge ] && [ $code = 0 ] && [ -e "$HOME/git-merge-taints" ]; then
  rm -f "$HOME/git-merge-taints"; echo extra > extra.txt; ${real} add extra.txt; ${real} -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --amend --no-edit
fi
exit $code
`);
  chmodSync(join(b.home, "bin", "git"), 0o755);
}

test("on a branch, a merge git can't work out beforehand stops the update before anything changes (never merged unchecked)", () => {
  const b = box("harbor");
  gitStandIn(b);
  writeFileSync(join(b.home, "git-merge-tree-fails"), "");
  const was = head(b);
  commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.deepEqual([r.status.state, r.status.check, r.status.step], ["failed", "inconclusive", "merging"]);
  assert.match(r.status.detail, new RegExp(`git couldn't work out the merge of the core's [0-9a-f]{7} into harbor; nothing was changed, still ${was}`));
  assert.equal(head(b), was, "never merged");
  assert.equal(readFileSync(join(b.os, "app.txt"), "utf8"), "one\n");
  assert.doesNotMatch(r.out, /== Checking the catalog add-ons|== Merging/, "neither checked nor merged");
  assert.equal(calls(b), "", "nothing built or restarted");
  assert.ok(wired(b), "still wired");
  assert.equal(changeLockHeld(b.os), false);

  // a merge that collides is refused from the preview, before the live clone is touched
  const c = box("harbor");
  commit(c.os, { "app.txt": "mine\n" }, "my own change to app.txt");
  const wasC = head(c);
  commit(c.work, { "app.txt": "theirs\n" }, "core change to app.txt"); git(c.work, "push", "-q");
  const rc = run(c);
  assert.equal(rc.code, 3, rc.out);
  assert.equal(rc.status.state, "conflict");
  assert.match(rc.status.detail, /change the same lines in: app\.txt; harbor is still/);
  assert.equal(head(c), wasC);
  assert.doesNotMatch(rc.out, /== Merging/, "never merged live");
  assert.ok(!existsSync(join(c.os, ".git", "MERGE_HEAD")));
  assert.ok(wired(c));
});

test("on a branch, a merge that doesn't come out as the tree that was checked is put back", () => {
  const b = box("harbor");
  gitStandIn(b);
  writeFileSync(join(b.home, "git-merge-taints"), "");
  const was = head(b);
  commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.status.state, "failed");
  assert.match(r.status.detail, new RegExp(`didn't come out as checked; back on ${was}`));
  assert.equal(head(b), was);
  assert.ok(!existsSync(join(b.os, "extra.txt")));
  assert.doesNotMatch(calls(b), /restart|--outDir dist\.next/);
  assert.ok(wired(b));
});

test("the exact commit fetched is the one checked and merged, even if the branch name moves meanwhile", () => {
  const b = box();
  const checked = commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  // another commit the clone also fetches (on another branch), never checked with the add-ons
  git(b.work, "switch", "-q", "-c", "other");
  const unchecked = commit(b.work, { "app.txt": "unchecked\n", BREAKS_HELLO: "x\n" }, "not checked"); git(b.work, "push", "-q", "origin", "other");
  git(b.work, "switch", "-q", "main");
  // while the add-ons are checked, something moves the clone's origin/main to it (a fetch of a force-push, say)
  writeFileSync(join(b.home, "bin", "npx"), readFileSync(join(b.home, "bin", "npx"), "utf8").replace('echo "npx $*" >> "$HOME/calls"', `echo "npx $*" >> "$HOME/calls"
if [ "$1" = tsc ] && [ -e "$HOME/move-main" ]; then rm -f "$HOME/move-main"; git -C ${JSON.stringify(b.os)} update-ref refs/remotes/origin/main "$(git -C ${JSON.stringify(b.os)} rev-parse origin/other)"; fi`));
  writeFileSync(join(b.home, "move-main"), "");
  const r = run(b);
  assert.equal(r.code, 0, r.out);
  assert.ok(!existsSync(join(b.home, "move-main")), "the branch name was moved during the check");
  assert.equal(git(b.os, "rev-parse", "--short", "origin/main"), unchecked);
  assert.equal(head(b), checked, "the commit that was checked is the one merged");
  assert.equal(readFileSync(join(b.os, "app.txt"), "utf8"), "two\n");
  assert.equal(r.status.state, "ok");
});

test("add-ons that can't be wired into the new core put the update back, never reported as done", () => {
  const b = box();
  const was = head(b);
  // the new core's sync script doesn't run (its own bug): the add-ons can't be wired into its lists
  commit(b.work, { "scripts/sync-addons.mjs": "process.exit(1);\n", "app.txt": "two\n" }, "core with a broken sync"); git(b.work, "push", "-q");
  const r = run(b);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.status.state, "failed");
  assert.match(r.status.detail, new RegExp(`the catalog add-ons couldn't be wired into [0-9a-f]{7}; back on ${was}, still running`));
  assert.equal(head(b), was, "put back");
  assert.equal(ui(b), "old");
  assert.doesNotMatch(calls(b), /restart|--outDir dist\.next/, "not built or restarted without its add-ons");
  assert.ok(wired(b), "wired again on the code it's back on");
  assert.equal(changeLockHeld(b.os), false);
});

test("the health check asks the address the server logged, an IPv6 one in brackets", () => {
  for (const [listen, want] of [["::1", "http://[::1]:4100/os/login"], ["::", "http://[::1]:4100/os/login"], ["0.0.0.0", "http://127.0.0.1:4100/os/login"], ["127.0.0.1", "http://127.0.0.1:4100/os/login"], ["[::1]", "http://[::1]:4100/os/login"]]) {
    const b = box();
    writeFileSync(join(b.home, "listen"), listen);
    commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
    const r = run(b);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.status.state, "ok");
    assert.deepEqual([...new Set(readFileSync(join(b.home, "curls"), "utf8").trim().split("\n"))], [want], listen);
  }
});

test("update.sh makes ~/.cache private under Ubuntu's umask (002), so a check with add-ons installed can be staged there", () => {
  const b = box();
  commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
  const r = spawnSync("/bin/sh", ["-c", 'umask 0002 && mkdir "$HOME/control" && exec bash "$0" "$@"', SCRIPT, "--dir", b.os, "--name", "testos"], {
    encoding: "utf8", timeout: 120_000,
    env: { PATH: `${join(b.home, "bin")}:${process.env.PATH}`, HOME: b.home, OSDIR: b.os, TMPDIR: join(b.root, "tmp") },
  });
  assert.equal(statSync(join(b.home, "control")).mode & 0o777, 0o775, "the umask was 002");
  assert.equal(r.status, 0, (r.stdout ?? "") + (r.stderr ?? ""));
  assert.equal(statSync(join(b.home, ".cache")).mode & 0o777, 0o700);
  assert.match(r.stdout, /== Checking the catalog add-ons against/);
  assert.match(r.stdout, /== LIVE /);
});

test("an add-on a catalog template installed is kept across core updates, and a core that breaks it is refused naming it", async () => {
  // a local catalog with hello (it imports the core's lib/greet.ts) and a template that brings it with a switch
  const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
  const sha = (body: string) => createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
  const helloFiles: Record<string, string> = {
    "addon.json": JSON.stringify({ id: "hello", name: "Hello Starter", version: "1.0.0", description: "Says hi.", author: "Bruce Works", entry: { defs: "addon.ts", client: "client.ts", server: "server.ts" } }),
    "addon.ts": "import { greet } from '../../lib/greet.ts';\nexport default { id: 'hello', hi: greet() };\n",
    "client.ts": "export default { id: 'hello' };\n",
    "server.ts": "export default { id: 'hello', mount() {} };\n",
  };
  const pins = Object.entries(helloFiles).map(([path, body]) => ({ path, sha256: sha(body) }));
  const helloSha = computeBundleSha256(pins);
  const parts = { addons: [{ id: "hello", commit: COMMIT, sha256: helloSha }], features: ["pages"] };
  const template = { id: "hello-desk", name: "Hello Desk", description: "Hello Starter with Pages.", author: "Bruce Works", version: "1.0.0", official: true, commit: COMMIT, sha256: computeTemplateSha256({ id: "hello-desk", ...parts }), ...parts };
  const doc = {
    version: 1, skins: [], templates: [template],
    addons: [{ id: "hello", name: "Hello Starter", description: "Says hi.", author: "Bruce Works", version: "1.0.0", category: "Starter", official: true, commit: COMMIT, sha256: helloSha, permissions: [], path: "addons/hello", files: pins }],
  };
  const served: Record<string, Buffer> = { "/catalog.json": Buffer.from(JSON.stringify(doc)) };
  for (const [rel, body] of Object.entries(helloFiles)) served[`/addons/hello/${rel}`] = Buffer.from(body, "utf8");
  const cat = createServer((req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (!Object.hasOwn(served, u.pathname)) { res.writeHead(404).end(); return; }
    res.writeHead(200).end(served[u.pathname]);
  });
  await new Promise<void>((r) => cat.listen(0, "127.0.0.1", r));
  try {
    // an OS (a clone of the core, no add-ons yet) that the template installs into, through a real server
    const b = box(null, false);
    const sb = await sandbox();
    configure(sb, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
    servers.push(await start(sb, {
      BWOS_CATALOG_URL: `http://127.0.0.1:${(cat.address() as { port: number }).port}`, BWOS_CATALOG_REPO_ROOT: b.os, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_NO_BUILD: "1",
    }, REPO, "server/start.ts")); // started the way every launcher starts the OS (add-on changes need it)
    const api = client(sb);
    const r = await api.post("/os/api/catalog/templates/install", { id: "hello-desk", confirmed: true, confirmedCodeExecution: true, commit: template.commit, sha256: template.sha256 });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual(r.data.installed, { skin: null, addons: ["Hello Starter"], features: ["Pages"] });
    // on the list the updater keeps, with its own pins; wired; and only the wiring is what git sees
    assert.deepEqual(readAddonList(b.os).addons.map((a) => [a.id, a.commit, a.sha256]), [["hello", COMMIT, helloSha]]);
    assert.ok(wired(b));
    assert.deepEqual(changed(b), ["addons/client.ts", "addons/defs.ts", "addons/server.ts"], "the wiring is all git sees");
    const before = kept(b);

    // a core update: checked with the add-on first, merged, wired again, the add-on untouched
    const core = commit(b.work, { "app.txt": "two\n" }, "core change"); git(b.work, "push", "-q");
    const up = run(b);
    assert.equal(up.code, 0, up.out);
    assert.deepEqual([up.status.state, up.status.detail], ["ok", `LIVE ${core}`]);
    assert.match(up.out, /== Checking the catalog add-ons against/);
    assert.equal(head(b), core);
    assert.ok(wired(b));
    assert.deepEqual(kept(b), before);
    assert.deepEqual(readAddonList(b.os).addons.map((a) => [a.id, a.commit, a.sha256]), [["hello", COMMIT, helloSha]]);
    assert.ok(noStages(b));

    // a core that drops what it needs is refused before anything changes, and names it
    const was = head(b);
    commit(b.work, { "lib/greet.ts": null, "app.txt": "three\n" }, "core drops greet"); git(b.work, "push", "-q");
    const bad = run(b);
    assert.equal(bad.code, 1, bad.out);
    assert.deepEqual([bad.status.state, bad.status.addon], ["failed", "hello"]);
    assert.equal(head(b), was);
    assert.ok(existsSync(join(b.os, "lib", "greet.ts")));
    assert.ok(wired(b));
    assert.deepEqual(kept(b), before);
  } finally {
    await new Promise<void>((r) => cat.close(() => r()));
  }
});
