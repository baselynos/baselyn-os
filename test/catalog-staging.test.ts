// Catalog add-on staging and the health-checked switch (server/catalog-addons.ts, server/catalog-txn.ts,
// server/catalog-cli.ts), without a server:
//   - a staged install passes its checks in a throwaway copy, and the live OS isn't touched by any of it
//   - a failed check (typecheck, build or smoke) names the add-on at fault, and the live OS stays byte-identical
//   - staged paths are contained: no escaping the add-on's folder, no links copied, staging only in a private folder
//     (owned by this user, mode 700, no links, never a shared one like /tmp), no link anywhere on the way into addons/
//   - the switch puts every replaced path aside beside it; a failed health check after the restart puts all of it back
//     (newest first, safe to run twice), restarts the OS and says so in plain words
//   - a switch stopped at any step (a crash, a disk error such as EXDEV) is put back exactly, by the next server start
//     or the guard, and a fresh install's folder never stays behind; nothing new starts while one is pending
//   - the journal is checked before anything is moved or deleted: a path outside the OS or its private staging folder
//     is refused
//   - the guard takes its lock before it reads anything, acts only on the change it was started for, never keeps a
//     change past its time (counted from the switch, so a replacement guard gets no fresh window), and asks the host
//     the OS listens on (::1, localhost, 127.0.0.1)
//   - a healthy restart with the right add-ons keeps the change; the guard runs as its own process (catalog-cli guard)
//   - one lock for catalog changes and core updates; a smoke run loads add-ons that read the OS's config and data
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import {
  checkInstalled, checkStage, copyCodeIntoStage, ensurePrivateDir, exportGitIntoStage, hashFolder, listChanges, listEntryFromStage, listPath,
  makeStageDir, PlainRefusal, putAddonInStage, readAddonList, removeStage, wireStage, writeAddonListFile, type AddonList,
} from "../server/catalog-addons.ts";
import {
  APPLY_WINDOW_MS, applyTxn, bootFile, CHANGE_LOCK, changeLockHeld, changePending, commitTxn, guardRunning, healthUrlFor, lockHeld, noteBoot,
  PENDING_MARKER, prepareTxn, probeHttp, readLast, readTxn, recoverInterrupted, rollbackTxn, SimulatedStop, STAGE_REL, stageRoot, superviseTxn,
  switchPending, takeChangeLock, tidyAfterChanges, tryLock, txnFile, type GuardDeps, type ItemPhase, type Txn,
} from "../server/catalog-txn.ts";
import { ADDON_DEFS } from "../addons/defs.ts";
import type { AddonDef } from "../src/lib/addon.ts";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "server", "catalog-cli.ts");
const temps: string[] = [];
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); temps.push(d); return d; };

// A process id nothing runs as (the server that made the switch, already gone).
const GONE_PID = 2 ** 22 - 7;

const LISTS: Record<string, string> = {
  "defs.ts": `import type { AddonDef } from "../src/lib/addon.ts";\nimport branchOnly from "./branch-only/addon.ts";\nexport const ADDON_DEFS = [\n  branchOnly,\n] as const satisfies readonly AddonDef[];\n`,
  "client.ts": `import type { AddonClient } from "../src/lib/addon.ts";\nexport const ADDON_CLIENTS = [\n] as const satisfies readonly AddonClient[];\n`,
  "ui.ts": `import type { AddonUi } from "../src/lib/addon-ui.ts";\nexport const ADDON_UIS: readonly AddonUi[] = [\n];\n`,
  "server.ts": `import type { ServerAddon } from "../server/addon-kit.ts";\nexport const SERVER_ADDONS: readonly ServerAddon[] = [\n];\n`,
};

/** An OS's code: a branch add-on of its own, the four lists, some core code and a built interface. */
function fakeRoot(): string {
  const root = temp("bwos-stage-root-");
  mkdirSync(join(root, "addons", "branch-only"), { recursive: true });
  writeFileSync(join(root, "addons", "branch-only", "addon.ts"), "export default { id: 'branch-only' };\n");
  for (const [f, body] of Object.entries(LISTS)) writeFileSync(join(root, "addons", f), body);
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib", "greet.ts"), "export const greet = () => 'hi';\n");
  writeFileSync(join(root, "package.json"), "{}\n");
  mkdirSync(join(root, "dist"));
  writeFileSync(join(root, "dist", "index.html"), "old interface\n");
  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data", "secret.json"), "{\"never\":\"copied\"}\n");
  return root;
}

function helloFiles(version = "1.0.0", addonTs = "import { greet } from '../../lib/greet.ts';\nexport default { id: 'hello', hi: greet() };\n"): Map<string, Buffer> {
  return new Map(Object.entries({
    "addon.json": JSON.stringify({ id: "hello", name: "Hello Starter", version, description: "Minimal reference add-on.", entry: { defs: "addon.ts", client: "client.ts", server: "server.ts" } }),
    "addon.ts": addonTs,
    "client.ts": "export default { id: 'hello' };\n",
    "server.ts": "export default { id: 'hello', mount() {} };\n",
  }).map(([k, v]) => [k, Buffer.from(v, "utf8")]));
}

/** Every path under `dir` with what it holds (a file's digest, a link's target, or "dir"); the change lock's own file
 *  (made once and kept, like any lock file) isn't part of what a change touches. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (cur: string) => {
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, e.name);
      const rel = relative(dir, p);
      if (rel === ".bwos-change.lock" || rel === ".bwos-change.lock-journal") continue;
      if (e.isSymbolicLink()) out[rel] = `link:${readlinkSync(p)}`;
      else if (e.isDirectory()) { out[rel] = "dir"; walk(p); }
      else out[rel] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

const node = (code: string) => ({ cmd: process.execPath, args: ["-e", code] });
const PASS = node("process.exit(0)");

/** A new staged copy's folder in the private staging folder of the OS whose data is `data` (as server/catalog.ts
 *  makes it: data/catalog-addons/stage/<label>-<random>). */
const stageIn = (data: string, label: string) => makeStageDir(data, STAGE_REL, label);

/** Run `fn` while this process holds the OS's change lock (as a server making a change, or update.sh, would). */
function holding<T>(root: string, fn: () => T): T {
  const release = takeChangeLock(root);
  assert.ok(release, "the change lock was free");
  try { return fn(); } finally { release!(); }
}

/** A staged copy of `root` with hello put in and wired (in `data`'s private staging folder). */
function stageWithHello(root: string, files = helloFiles(), data = temp("bwos-stage-data-")): string {
  const stage = stageIn(data, "install-hello");
  copyCodeIntoStage(root, stage);
  putAddonInStage(stage, "hello", files);
  wireStage(stage);
  return stage;
}

test("a staged install passes its typecheck, build and smoke run in a throwaway copy, and the live OS isn't touched", async () => {
  const root = fakeRoot();
  const before = tree(root);
  const stage = stageWithHello(root);

  // the stage is owner-only, holds the code but never the data, built interfaces or the stage itself
  assert.equal(statSync(stage).mode & 0o777, 0o700);
  assert.ok(existsSync(join(stage, "lib", "greet.ts")));
  assert.ok(!existsSync(join(stage, "data")), "the OS's data is never copied into a staged copy");
  assert.ok(!existsSync(join(stage, "dist")), "the built interface is rebuilt, not copied");
  // the add-on folder ignores itself in git, and the lists are wired in the stage only
  assert.match(readFileSync(join(stage, "addons", "hello", ".gitignore"), "utf8"), /^\*$/m);
  assert.ok(readFileSync(join(stage, "addons", "defs.ts"), "utf8").includes("./hello/addon.ts"));
  assert.ok(readFileSync(join(stage, "addons", "defs.ts"), "utf8").includes("./branch-only/addon.ts"), "the branch's own add-on stays");
  assert.ok(readFileSync(join(stage, "addons", "server.ts"), "utf8").includes("./hello/server.ts"));

  const ran: string[] = [];
  const r = await checkStage(stage, {
    steps: ["typecheck", "build", "smoke"],
    present: ["hello"],
    cli: CLI,
    commands: {
      typecheck: node("require('fs').writeFileSync('typecheck-ran', process.cwd())"),
      build: node("require('fs').mkdirSync('dist'); require('fs').writeFileSync('dist/index.html', 'new interface')"),
    },
    log: (l) => ran.push(l),
  });
  assert.deepEqual(r, { ok: true, switches: [] }, "the smoke check says which feature switches its add-ons bring: none");
  assert.deepEqual(ran, [], "nothing to report");
  // each step ran in the staged copy, never the live one
  assert.ok(existsSync(join(stage, "typecheck-ran")));
  assert.equal(readFileSync(join(stage, "dist", "index.html"), "utf8"), "new interface");
  assert.deepEqual(tree(root), before, "the live OS is byte-identical after staging and checking");

  // the list entry is what's in the stage, file by file
  const entry = listEntryFromStage(stage, "hello", { commit: "a".repeat(40), sha256: "b".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" });
  assert.equal(entry.name, "Hello Starter");
  assert.deepEqual(entry.files.map((f) => f.path).sort(), [".gitignore", "addon.json", "addon.ts", "client.ts", "server.ts"]);
  removeStage(stage);
  assert.ok(!existsSync(stage));
});

test("a failed check names the add-on and its step, and leaves the live OS untouched", async () => {
  const root = fakeRoot();
  const before = tree(root);

  // typecheck: the compiler's output points at the add-on's file
  const s1 = stageWithHello(root);
  const tsc = await checkStage(s1, {
    steps: ["typecheck", "build", "smoke"], present: ["hello"], cli: CLI,
    commands: { typecheck: node("console.log(\"addons/hello/addon.ts(1,24): error TS2307: Cannot find module '../../lib/gone.ts'\"); process.exit(2)"), build: PASS },
  });
  assert.deepEqual(tsc, { ok: false, step: "typecheck", addon: "hello", timedOut: false });

  // build: a failure that points at nothing in particular isn't put on the add-on
  const build = await checkStage(s1, {
    steps: ["typecheck", "build"], present: ["hello"], cli: CLI,
    commands: { typecheck: PASS, build: node("console.error('src/main.tsx: something broke'); process.exit(1)") },
  });
  assert.deepEqual(build, { ok: false, step: "build", addon: null, timedOut: false });

  // a step that runs too long is stopped and says so
  const slow = await checkStage(s1, { steps: ["typecheck"], present: ["hello"], cli: CLI, commands: { typecheck: node("setTimeout(() => {}, 60000)") }, timeoutsMs: { typecheck: 300 } });
  assert.deepEqual(slow, { ok: false, step: "typecheck", addon: null, timedOut: true });
  removeStage(s1);

  // smoke (real): an add-on whose code doesn't load in the staged copy
  const s2 = stageWithHello(root, helloFiles("1.0.0", "import { greet } from '../../lib/gone.ts';\nexport default { id: 'hello', hi: greet() };\n"));
  const smoke = await checkStage(s2, { steps: ["smoke"], present: ["hello"], cli: CLI });
  assert.deepEqual(smoke, { ok: false, step: "smoke", addon: "hello", timedOut: false });
  removeStage(s2);

  // smoke (real): an add-on part that says it's another add-on
  const s3 = stageWithHello(root, helloFiles("1.0.0", "export default { id: 'someone-else' };\n"));
  assert.deepEqual(await checkStage(s3, { steps: ["smoke"], present: ["hello"], cli: CLI }), { ok: false, step: "smoke", addon: "hello", timedOut: false });
  removeStage(s3);

  // smoke (real): a removal whose lists still name the add-on
  const s4 = stageWithHello(root);
  rmSync(join(s4, "addons", "hello", "addon.json"));
  assert.deepEqual(await checkStage(s4, { steps: ["smoke"], present: [], absent: ["hello"], cli: CLI }), { ok: false, step: "smoke", addon: "hello", timedOut: false });
  removeStage(s4);

  assert.deepEqual(tree(root), before, "the live OS is byte-identical after every failed check");
});

test("staged paths are contained: no escaping the add-on's folder, no links copied in, no bad names", () => {
  const root = fakeRoot();
  const outside = temp("bwos-stage-outside-");
  writeFileSync(join(outside, "private.txt"), "not for the stage\n");
  symlinkSync(outside, join(root, "linked-folder"), "dir");
  symlinkSync(join(outside, "private.txt"), join(root, "lib", "linked.ts"));
  const data0 = temp("bwos-stage-data-");
  const stage = stageIn(data0, "../../escape");
  assert.equal(dirname(stage), realpathSync(stageRoot(data0)), "a label can't move the staging folder");
  copyCodeIntoStage(root, stage);
  assert.ok(!existsSync(join(stage, "linked-folder")), "a linked folder isn't copied");
  assert.ok(!existsSync(join(stage, "lib", "linked.ts")), "a linked file isn't copied");

  const one = (rel: string) => new Map([["addon.json", Buffer.from("{}")], [rel, Buffer.from("x")]]);
  assert.throws(() => putAddonInStage(stage, "hello", one("../escape.ts")), /isn't a file name|outside/);
  assert.throws(() => putAddonInStage(stage, "hello", one("/etc/passwd")), /isn't a file name|outside/);
  assert.throws(() => putAddonInStage(stage, "hello", one("sub/../../x.ts")), /isn't a file name|outside/);
  assert.throws(() => putAddonInStage(stage, "../core", helloFiles()), /isn't allowed/);
  assert.throws(() => putAddonInStage(stage, "Hello", helloFiles()), /isn't allowed/);
  assert.ok(!existsSync(join(stage, "escape.ts")) && !existsSync(join(stage, "addons", "escape.ts")));
  // a release staged from git never carries links either
  const repo = temp("bwos-stage-git-");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  writeFileSync(join(repo, "a.txt"), "a\n");
  symlinkSync("/etc/hosts", join(repo, "hosts-link"));
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"], { cwd: repo });
  const gstage = stageIn(temp("bwos-stage-data-"), "update");
  assert.throws(() => exportGitIntoStage(repo, "--output=/tmp/x", gstage), /isn't a release/);
  assert.throws(() => exportGitIntoStage(repo, "HEAD;rm -rf /", gstage), /isn't a release/);
  // a link in the release is refused, never trimmed quietly (what's checked has to be what would go live)
  assert.throws(() => exportGitIntoStage(repo, "HEAD", gstage), (e: any) => e instanceof PlainRefusal && /has a link in it/.test(e.message));
  // a link where an add-on list goes, or as addons/ itself: the same
  for (const plant of [
    (r: string) => { mkdirSync(join(r, "addons"), { recursive: true }); symlinkSync("../a.txt", join(r, "addons", "defs.ts")); },
    (r: string) => { symlinkSync(".", join(r, "addons")); },
  ]) {
    const r2 = temp("bwos-stage-git-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: r2 });
    writeFileSync(join(r2, "a.txt"), "a\n");
    plant(r2);
    execFileSync("git", ["add", "-A"], { cwd: r2 });
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "x"], { cwd: r2 });
    assert.throws(() => exportGitIntoStage(r2, "HEAD", stageIn(temp("bwos-stage-data-"), "update")), PlainRefusal);
  }
  // without the link, the same release goes in whole
  rmSync(join(repo, "hosts-link"));
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "y"], { cwd: repo });
  const g2 = stageIn(temp("bwos-stage-data-"), "update");
  exportGitIntoStage(repo, "HEAD", g2);
  assert.equal(readFileSync(join(g2, "a.txt"), "utf8"), "a\n");
});

// ---------------------------------------------------------------------------------------------------------------------
// The switch and the guard

/** A live OS with hello 1.0.0 installed from the catalog (list, wiring, built interface), and a staged 2.0.0. */
function installedAndStaged() {
  const root = fakeRoot();
  const data = temp("bwos-stage-data-");
  // hello 1.0.0 is installed: its folder, the wired lists and the list of catalog add-ons
  const s0 = stageWithHello(root, helloFiles("1.0.0"), data);
  rmSync(join(root, "addons"), { recursive: true });
  execFileSync("cp", ["-R", join(s0, "addons"), join(root, "addons")]);
  const list: AddonList = { version: 1, addons: [listEntryFromStage(s0, "hello", { commit: "a".repeat(40), sha256: "b".repeat(64), source: "test", installedAt: "2026-12-01T00:00:00Z" })] };
  writeAddonListFile(listPath(root), list);
  removeStage(s0);
  // hello 2.0.0 staged and "built"
  const stage = stageWithHello(root, helloFiles("2.0.0", "export default { id: 'hello', v: 2 };\n"), data);
  writeAddonListFile(listPath(stage), { version: 1, addons: [listEntryFromStage(stage, "hello", { commit: "c".repeat(40), sha256: "d".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" })] });
  mkdirSync(join(stage, "dist"));
  writeFileSync(join(stage, "dist", "index.html"), "new interface\n");
  return { root, data, stage };
}

function switchSpec(root: string, stage: string, over: Partial<Txn> = {}) {
  return {
    action: "install" as const,
    addon: { id: "hello", name: "Hello Starter" },
    root,
    stage,
    oldPid: GONE_PID,
    health: { url: "http://127.0.0.1:9/os/login", unit: "testos", deadlineMs: 10_000, settleMs: 1_000 },
    expect: { present: ["hello"], absent: [] },
    items: [
      { live: "addons/hello", kind: "dir" as const, next: join(stage, "addons", "hello") },
      ...["defs.ts", "client.ts", "ui.ts", "server.ts", ".catalog.json"].map((f) => ({ live: `addons/${f}`, kind: "file" as const, next: join(stage, "addons", f) })),
      { live: "dist", kind: "dir" as const, next: join(stage, "dist") },
    ],
    ...over,
  };
}

/** A fresh install of hello (it wasn't there before) staged in `data`'s private folder, with its list. */
function freshStaged() {
  const root = fakeRoot();
  const data = temp("bwos-stage-data-");
  const stage = stageWithHello(root, helloFiles(), data);
  writeAddonListFile(listPath(stage), { version: 1, addons: [listEntryFromStage(stage, "hello", { commit: "a".repeat(40), sha256: "b".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" })] });
  mkdirSync(join(stage, "dist"));
  writeFileSync(join(stage, "dist", "index.html"), "new interface\n");
  return { root, data, stage };
}

/** What a switch leaves beside what it switched (none once it's settled), and its pending marker. */
function leftovers(root: string): string[] {
  const real = realpathSync(root);
  return [
    ...readdirSync(real).filter((n) => n.startsWith(".catalog-swap-") || n === ".bwos-catalog-pending"),
    ...readdirSync(join(real, "addons")).filter((n) => n.startsWith(".catalog-swap-")).map((n) => `addons/${n}`),
  ];
}

/** A test hook for applyTxn: stop (as if the process died) or fail (an error such as EXDEV) right after a step. */
const stopAt = (item: number, phase: ItemPhase, error?: Error) => (i: number, p: ItemPhase) => {
  if (i === item && p === phase) throw error ?? new SimulatedStop();
};

/** Guard stand-ins on a made-up clock (starting now): the probe answers `answer()`, restarts are counted. */
function fakeDeps(answer: () => number | null) {
  let clock = Date.now();
  const restarts: (string | null)[] = [];
  const deps: GuardDeps = {
    probe: async () => answer(),
    alive: (pid) => pid === process.pid,
    restart: async (unit) => { restarts.push(unit); return true; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  return { deps, restarts };
}

const PLAIN = /^[^`{}<>\\]*$/; // no code, markup or paths in what the owner reads
function assertPlain(message: string) {
  assert.match(message, PLAIN);
  assert.doesNotMatch(message, /[0-9a-f]{7,}|Error|errno|ENOENT|EACCES|stack|exit code|\bat \S+:\d+/i, `plain words only: ${message}`);
}

test("a failed health check after the switch puts everything back, byte for byte, and restarts the OS on it", async () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  assert.equal(txn.state, "switched");
  assert.ok(switchPending(data));
  // switched: the new add-on, lists and interface are live, the old ones kept in the snapshot
  assert.equal(readFileSync(join(root, "dist", "index.html"), "utf8"), "new interface\n");
  assert.match(readFileSync(join(root, "addons", "hello", "addon.json"), "utf8"), /2\.0\.0/);
  assert.equal(readAddonList(root).addons[0].version, "2.0.0");
  // every replaced path is put aside right beside it (same folder, so no rename crosses disks)
  txn.items.forEach((item, i) => {
    const aside = join(dirname(join(txn.root, item.live)), `.catalog-swap-${txn.id}-${i}-old`);
    assert.equal(existsSync(aside), item.had, `${item.live} is put aside beside itself`);
  });
  assert.ok(existsSync(join(root, ".bwos-catalog-pending")), "update.sh sees the change is pending");

  // the new server never comes up (no boot stamp, nothing answers): the guard gives up at the deadline
  let restarted = false;
  const { deps, restarts } = fakeDeps(() => (restarted ? 200 : null));
  const realRestart = deps.restart;
  deps.restart = async (u) => { restarted = true; return realRestart(u); };
  assert.equal(await superviseTxn(data, root, deps), "rolled_back");
  assert.deepEqual(tree(root), before, "the add-on, the four lists, the catalog list and the interface are all put back");
  assert.deepEqual(restarts, ["testos"], "the OS is restarted once, on what it had");
  const last = readLast(data)!;
  assert.equal(last.state, "rolled_back");
  assert.equal(last.message, "Installing Hello Starter was undone because your OS didn't start cleanly in time afterwards. Everything was put back the way it was, and your OS is running its previous version.");
  assertPlain(last.message);
  assert.equal(readTxn(data)!.state, "rolled_back");
  assert.ok(!switchPending(data) && !changePending(data));
  assert.deepEqual(leftovers(root), [], "nothing put aside is left behind, and the pending marker is gone");

  // putting back again (a guard started twice after a crash) changes nothing
  rollbackTxn(data, root, readTxn(data)!);
  assert.deepEqual(tree(root), before);
  // and a later change can go ahead
  const next = switchSpec(root, stageWithHello(root, helloFiles(), data));
  next.items = next.items.filter((i) => i.live !== "dist");
  assert.doesNotThrow(() => prepareTxn(data, next));
});

test("a server that comes up without the add-on it should have is put back too, with a plain reason", async () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  // the new server writes its boot stamp, but hello isn't among the add-ons it loaded
  noteBoot(data, ["branch-only"]);
  assert.equal(JSON.parse(readFileSync(bootFile(data), "utf8")).txn, txn.id);
  const { deps } = fakeDeps(() => 200);
  assert.equal(await superviseTxn(data, root, deps), "rolled_back");
  assert.deepEqual(tree(root), before);
  const last = readLast(data)!;
  assert.match(last.message, /^Installing Hello Starter was undone because your OS started without loading the add-ons it should have\./);
  assertPlain(last.message);
});

test("a server that comes up healthy with the add-on keeps the change, and what was put aside and the staged copy go", async () => {
  const { root, data, stage } = installedAndStaged();
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  noteBoot(data, ["branch-only", "hello"]);
  const { deps, restarts } = fakeDeps(() => 302);
  assert.equal(await superviseTxn(data, root, deps), "committed");
  assert.deepEqual(restarts, [], "nothing restarted");
  assert.equal(readFileSync(join(root, "dist", "index.html"), "utf8"), "new interface\n");
  assert.equal(readAddonList(root).addons[0].version, "2.0.0");
  assert.deepEqual(checkInstalled(root), [], "the installed files match the list");
  assert.ok(!existsSync(stage) && !existsSync(txn.stage!) && !existsSync(bootFile(data)), "the staged copy (bound to the change by its id) goes");
  assert.equal(txn.stage, join(realpathSync(stageRoot(data)), txn.id));
  assert.deepEqual(leftovers(root), [], "what was put aside goes, and so does the pending marker");
  assert.ok(txn.items.length > 0);
  assert.equal(readTxn(data)!.state, "committed");
  assert.equal(readLast(data)!.message, "Hello Starter is installed and your OS started cleanly with it.");
});

test("a switch that stops part-way puts back what it had moved; a fresh install put back leaves no folder behind", () => {
  // part-way: the staged lists vanish after the add-on folder moved in
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = prepareTxn(data, switchSpec(root, stage));
  rmSync(join(txn.stage!, "addons", "ui.ts"));
  assert.throws(() => applyTxn(data, root, txn));
  assert.deepEqual(tree(root), before, "nothing half-switched is left live");
  assert.equal(readTxn(data)!.state, "rolled_back");

  assert.deepEqual(leftovers(root), []);

  // a fresh install (hello wasn't there before): putting it back takes the folder away and restores the lists
  const { root: root2, data: data2, stage: stage2 } = freshStaged();
  const before2 = tree(root2);
  const spec = switchSpec(root2, stage2);
  spec.items = spec.items.filter((i) => i.live !== "dist");
  const t2 = applyTxn(data2, root2, prepareTxn(data2, spec));
  assert.ok(existsSync(join(root2, "addons", "hello")) && existsSync(listPath(root2)));
  rollbackTxn(data2, root2, t2);
  assert.deepEqual(tree(root2), before2);
  assert.ok(!existsSync(join(root2, "addons", ".catalog.json")));

  // a live path that's a link, or isn't a plain folder or file, stops the change before anything moves
  const root3 = fakeRoot();
  const data3 = temp("bwos-stage-data-");
  const stage3 = stageWithHello(root3, helloFiles(), data3);
  symlinkSync(temp("bwos-stage-outside-"), join(root3, "addons", "hello"), "dir");
  assert.throws(() => prepareTxn(data3, switchSpec(root3, stage3)), (e: any) => e instanceof PlainRefusal && /link to somewhere else/.test(e.message));
  assert.ok(lstatSync(join(root3, "addons", "hello")).isSymbolicLink());
  assert.ok(!existsSync(txnFile(data3)), "nothing was written down");
  rmSync(join(root3, "addons", "hello"));
  rmSync(join(root3, "addons", "defs.ts"));
  mkdirSync(join(root3, "addons", "defs.ts"));
  assert.throws(() => prepareTxn(data3, switchSpec(root3, stage3)), /isn't a plain file/);
});

test("one guard at a time, and a change still being checked blocks the next one", async () => {
  const { root, data, stage } = installedAndStaged();
  applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  assert.throws(() => prepareTxn(data, switchSpec(root, stage)), /still being checked or put back/);
  // another guard holds the guard's lock: this one does nothing
  const { deps } = fakeDeps(() => 200);
  const other = tryLock(join(data, "catalog-addons", "guard.lock"));
  assert.ok(other);
  assert.equal(await superviseTxn(data, root, { ...deps, alive: (pid) => pid !== GONE_PID }), "skipped");
  assert.equal(readTxn(data)!.state, "switched", "the other guard decides");
  // a guard that died holds nothing (the operating system let go of its lock): the next one acts
  other!();
  const { deps: d2 } = fakeDeps(() => null);
  assert.equal(await superviseTxn(data, root, d2), "rolled_back");
});

test("the guard runs as its own process (catalog-cli guard) and puts a change back when nothing answers", () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage, { health: { url: "http://127.0.0.1:9/os/login", unit: null, deadlineMs: 1_500, settleMs: 100 } } as Partial<Txn>)));
  // it's told which change to watch, and the OS's folder (never taken from the journal): without either it does nothing
  assert.equal(spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root], { encoding: "utf8", timeout: 30_000 }).status, 1);
  assert.equal(spawnSync(process.execPath, [CLI, "guard", "--data", data, "--txn", txn.id], { encoding: "utf8", timeout: 30_000 }).status, 1);
  assert.equal(readTxn(data)!.state, "switched");
  // told another OS's folder: the journal isn't for it, nothing is touched
  const wrong = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", fakeRoot(), "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(wrong.stdout.trim(), "skipped");
  assert.equal(readTxn(data)!.state, "switched");
  const r = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root, "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "rolled_back");
  assert.deepEqual(tree(root), before);
  const last = readLast(data)!;
  assert.equal(last.state, "rolled_back");
  assert.match(last.message, /Everything was put back the way it was\. Start your OS again and it will run its previous version\.$/);
  assertPlain(last.message);
  assert.ok(existsSync(txnFile(data)));
  // with nothing switched, the guard does nothing
  const again = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root, "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(again.stdout.trim(), "skipped");
});

test("the add-on lists' catalog wiring is told apart from someone's own edits", () => {
  const { root } = installedAndStaged();
  const committed = Object.fromEntries(Object.entries(LISTS));
  assert.equal(listChanges(root, committed), "wiring", "hello's own lines only");
  // the lists as committed (parked for an update) count as wiring too
  for (const [f, body] of Object.entries(LISTS)) writeFileSync(join(root, "addons", f), body);
  assert.equal(listChanges(root, committed), "wiring");
  // a hand edit is someone's work
  writeFileSync(join(root, "addons", "ui.ts"), LISTS["ui.ts"] + "// mine\n");
  assert.equal(listChanges(root, committed), "other");
  // a hand-made add-on wired in isn't the catalog's
  writeFileSync(join(root, "addons", "ui.ts"), LISTS["ui.ts"]);
  mkdirSync(join(root, "addons", "mine"));
  writeFileSync(join(root, "addons", "mine", "addon.json"), JSON.stringify({ id: "mine", name: "Mine", version: "1", description: "x" }));
  writeFileSync(join(root, "addons", "mine", "addon.ts"), "export default { id: 'mine' };\n");
  wireStage(root);
  assert.equal(listChanges(root, committed), "other");
  // no catalog add-ons: nothing to tell apart
  rmSync(listPath(root));
  assert.equal(listChanges(root, committed), "none");
  // what's installed is checked against the list
  const r2 = installedAndStaged().root;
  assert.deepEqual(checkInstalled(r2), []);
  writeFileSync(join(r2, "addons", "hello", "client.ts"), "export default { id: 'hello', changed: true };\n");
  assert.deepEqual(checkInstalled(r2).map((p) => p.problem), ["Hello Starter's files were changed after it was installed."]);
  rmSync(join(r2, "addons", "hello"), { recursive: true });
  assert.deepEqual(checkInstalled(r2).map((p) => p.problem), ["Hello Starter's files are missing from this OS."]);
  assert.deepEqual(hashFolder(join(root, "addons", "branch-only")).map((f) => f.path), ["addon.ts"]);
});

// ---------------------------------------------------------------------------------------------------------------------
// Round 1 fixes: interrupted switches, the journal, the guard, the shared lock, private staging

test("a switch interrupted at any step is put back exactly on the next start, and nothing new starts until it is", () => {
  const stops: [number, ItemPhase][] = [[0, "copying"], [0, "placing"], [0, "switched"], [1, "saving"], [3, "placing"], [5, "switched"], [6, "ready"], [6, "saving"], [6, "placing"]];
  for (const [item, phase] of stops) {
    const { root, data, stage } = installedAndStaged();
    const before = tree(root);
    const txn = prepareTxn(data, switchSpec(root, stage));
    assert.throws(() => applyTxn(data, root, txn, { after: stopAt(item, phase) }), SimulatedStop);
    assert.equal(readTxn(data)!.state, "prepared", `${item}/${phase}: still prepared`);
    assert.ok(changePending(data));
    assert.throws(() => prepareTxn(data, switchSpec(root, stage)), /still being checked or put back/, "no new change over it");
    // its server still at work (it holds the change lock): left to it
    assert.equal(holding(root, () => recoverInterrupted(data, root)), "busy");
    assert.equal(readTxn(data)!.state, "prepared");
    // its server gone (the operating system let go of its lock; the next start): put back, byte for byte, nothing beside it
    assert.equal(recoverInterrupted(data, root), "recovered", `${item}/${phase}`);
    assert.deepEqual(tree(root), before, `${item}/${phase}: put back exactly`);
    assert.deepEqual(leftovers(root), [], `${item}/${phase}: nothing left beside it`);
    assert.equal(readTxn(data)!.state, "rolled_back");
    assert.ok(!changePending(data));
    const last = readLast(data)!;
    assert.equal(last.message, "Installing Hello Starter was stopped part-way, so everything was put back the way it was.");
    assertPlain(last.message);
  }

  // stopped part-way through its own undo ("rolling_back"): finished on the next start
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = prepareTxn(data, switchSpec(root, stage));
  assert.throws(() => applyTxn(data, root, txn, { after: stopAt(4, "placing") }), SimulatedStop);
  const half = readTxn(data)!;
  half.state = "rolling_back";
  half.items[6].phase = "restored"; // dist was never touched; the undo had begun from the end
  writeFileSync(txnFile(data), JSON.stringify(half));
  assert.ok(changePending(data));
  assert.equal(recoverInterrupted(data, root), "recovered", "an undo part-way is finished by whoever holds the lock next");
  assert.deepEqual(tree(root), before);
  assert.deepEqual(leftovers(root), []);

  // the guard puts back one whose server is gone, too, and restarts the OS on it (a server since may have loaded part)
  const b = installedAndStaged();
  const beforeB = tree(b.root);
  const tb = prepareTxn(b.data, switchSpec(b.root, b.stage));
  assert.throws(() => applyTxn(b.data, b.root, tb, { after: stopAt(2, "placing") }), SimulatedStop);
  const { deps, restarts } = fakeDeps(() => 200);
  return superviseTxn(b.data, b.root, deps, tb.id).then((r) => {
    assert.equal(r, "rolled_back");
    assert.deepEqual(tree(b.root), beforeB);
    assert.deepEqual(restarts, ["testos"]);
    assert.match(readLast(b.data)!.message, /^Installing Hello Starter was undone because it was stopped part-way\./);
  });
});

test("a fresh install that fails part-way (a disk error such as EXDEV, or a crash) never leaves its folder behind", () => {
  const exdev = () => Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
  for (const [item, phase] of [[0, "copying"], [0, "placing"], [0, "switched"], [3, "placing"], [6, "placing"], [6, "switched"]] as [number, ItemPhase][]) {
    const { root, data, stage } = freshStaged();
    const before = tree(root);
    const txn = prepareTxn(data, switchSpec(root, stage));
    assert.equal(txn.items[0].had, false, "hello wasn't there");
    assert.throws(() => applyTxn(data, root, txn, { after: stopAt(item, phase, exdev()) }), /EXDEV/);
    assert.ok(!existsSync(join(root, "addons", "hello")), `${item}/${phase}: the new add-on's folder is gone`);
    assert.ok(!existsSync(listPath(root)), `${item}/${phase}: and so is the list of catalog add-ons it brought`);
    assert.deepEqual(tree(root), before, `${item}/${phase}: everything else is as it was`);
    assert.deepEqual(leftovers(root), []);
    assert.equal(readTxn(data)!.state, "rolled_back");
  }
  // a crash right after the folder was moved into place (before the step was written down as done)
  const { root, data, stage } = freshStaged();
  const before = tree(root);
  const txn = prepareTxn(data, switchSpec(root, stage));
  assert.throws(() => applyTxn(data, root, txn, { after: stopAt(0, "placing") }), SimulatedStop);
  assert.ok(existsSync(join(root, "addons", "hello")), "it was moved in");
  assert.equal(recoverInterrupted(data, root), "recovered");
  assert.ok(!existsSync(join(root, "addons", "hello")), "and taken away again");
  assert.deepEqual(tree(root), before);
});

test("the journal is checked before anything is moved or deleted: the OS's own folder only, its change's own staged copy", async () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const outside = temp("bwos-stage-outside-");
  mkdirSync(join(outside, "addons", "hello"), { recursive: true });
  writeFileSync(join(outside, "keep.txt"), "mine\n");
  writeFileSync(join(outside, "addons", "hello", "keep.txt"), "mine too\n");
  const outsideBefore = tree(outside);
  // another OS's code, laid out like this one (its own addons/, its own lists)
  const otherOs = fakeRoot();
  const otherBefore = tree(otherOs);
  const linkToRoot = join(temp("bwos-stage-link-"), "os");
  symlinkSync(root, linkToRoot, "dir");
  const txn = prepareTxn(data, switchSpec(root, stage));
  assert.equal(txn.stage, join(realpathSync(stageRoot(data)), txn.id), "the staged copy is bound to the change by its id");
  assert.throws(() => applyTxn(data, root, txn, { after: stopAt(1, "saving") }), SimulatedStop);
  const real = readFileSync(txnFile(data), "utf8");
  const mid = tree(root);
  // a sibling staged copy in the same private staging folder (another change's, or one planted there)
  const sibling = join(stageRoot(data), "20261208000000-deadbeef");
  execFileSync("cp", ["-R", txn.stage!, sibling]);
  const siblingBefore = tree(sibling);
  const tampered: [string, (t: any) => void][] = [
    ["a staged copy outside the staging folder", (t) => { t.stage = outside; }],
    ["a staged copy deeper inside it", (t) => { t.stage = join(t.stage, "addons"); }],
    ["another change's staged copy beside it", (t) => { t.stage = sibling; }],
    ["another folder as the OS's", (t) => { t.root = outside; }],
    ["another OS's folder, laid out like this one", (t) => { t.root = otherOs; }],
    ["the OS's folder by a link", (t) => { t.root = linkToRoot; }],
    ["a path that isn't the OS's", (t) => { t.items[0].live = "../" + outside; }],
    ["core code", (t) => { t.items[0].live = "lib"; }],
    ["another add-on's folder", (t) => { t.items[0].live = "addons/branch-only"; }],
    ["a made-up id", (t) => { t.id = "../../x"; }],
    ["an old journal", (t) => { t.version = 1; }],
  ];
  for (const [what, tamper] of tampered) {
    const t = JSON.parse(real);
    tamper(t);
    writeFileSync(txnFile(data), JSON.stringify(t));
    assert.throws(() => recoverInterrupted(data, root), /doesn't hold together/, what);
    assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps), "skipped", what);
    assert.deepEqual(tree(outside), outsideBefore, `${what}: nothing outside was touched`);
    assert.deepEqual(tree(otherOs), otherBefore, `${what}: nothing in the other OS was touched`);
    assert.deepEqual(tree(sibling), siblingBefore, `${what}: the other staged copy is untouched`);
    assert.deepEqual(tree(root), mid, `${what}: nothing in the OS was moved`);
  }
  // the journal right, but this OS's put-back asked for by a caller resolving another OS: refused too
  writeFileSync(txnFile(data), real);
  assert.throws(() => recoverInterrupted(data, otherOs), /doesn't hold together/);
  assert.deepEqual(tree(otherOs), otherBefore);
  // a link planted on the way (addons/ itself) is refused too
  const addonsReal = join(temp("bwos-stage-moved-"), "addons");
  execFileSync("mv", [join(root, "addons"), addonsReal]);
  symlinkSync(addonsReal, join(root, "addons"), "dir");
  assert.throws(() => recoverInterrupted(data, root), /doesn't hold together/);
  rmSync(join(root, "addons"));
  execFileSync("mv", [addonsReal, join(root, "addons")]);
  // something planted where a later item's put-aside copy goes (a link to somewhere else): refused before the first
  // thing is moved, not found part-way through the undo (the old undo renamed it into the live list's place)
  const plantedAt = join(root, "addons", `.catalog-swap-${txn.id}-5-old`);
  symlinkSync(join(outside, "keep.txt"), plantedAt);
  const planted = tree(root);
  assert.throws(() => recoverInterrupted(data, root), /doesn't hold together/);
  assert.deepEqual(tree(root), planted, "nothing moved: every path is checked first");
  assert.deepEqual(tree(outside), outsideBefore);
  rmSync(plantedAt);
  // the real journal still puts it all back
  assert.equal(recoverInterrupted(data, root), "recovered");
  assert.deepEqual(tree(root), before);
  // and a change can only be made with a staged copy inside this OS's private staging folder
  const elsewhere = makeStageDir(temp("bwos-stage-anchor-"), "stage", "install-hello");
  copyCodeIntoStage(root, elsewhere);
  assert.throws(() => prepareTxn(data, switchSpec(root, elsewhere)), (e: any) => e instanceof PlainRefusal && /private staging folder/.test(e.message));
  assert.ok(!changePending(data));
});

test("links on the way into addons/ are refused: the folder itself, the catalog list, an add-on folder", () => {
  // addons/.catalog.json as a link: never read through
  const root = fakeRoot();
  const elsewhere = temp("bwos-stage-outside-");
  writeFileSync(join(elsewhere, "list.json"), JSON.stringify({ version: 1, addons: [] }));
  symlinkSync(join(elsewhere, "list.json"), join(root, "addons", ".catalog.json"));
  assert.throws(() => readAddonList(root), PlainRefusal);
  // addons/ as a link: a staged copy can't be made from it
  const root2 = fakeRoot();
  const moved = join(temp("bwos-stage-moved-"), "addons");
  execFileSync("mv", [join(root2, "addons"), moved]);
  symlinkSync(moved, join(root2, "addons"), "dir");
  assert.throws(() => copyCodeIntoStage(root2, stageIn(temp("bwos-stage-data-"), "x")), PlainRefusal);
  assert.throws(() => readAddonList(root2), PlainRefusal);
  // an add-on folder that's a link (wired in by hand): refused in plain words, never quietly dropped from the lists
  const root3 = fakeRoot();
  const linked = temp("bwos-stage-outside-");
  writeFileSync(join(linked, "addon.ts"), "export default { id: 'linked' };\n");
  symlinkSync(linked, join(root3, "addons", "linked"), "dir");
  assert.throws(() => copyCodeIntoStage(root3, stageIn(temp("bwos-stage-data-"), "x")), (e: any) => e instanceof PlainRefusal && /link to somewhere else \(linked\)/.test(e.message) && !e.message.includes(linked));
});

test("an add-on wired in by hand whose files are gone stops the change instead of being quietly dropped", () => {
  const root = fakeRoot();
  rmSync(join(root, "addons", "branch-only"), { recursive: true }); // defs.ts still imports ./branch-only/addon.ts
  const data = temp("bwos-stage-data-");
  const stage = stageIn(data, "install-hello");
  copyCodeIntoStage(root, stage);
  putAddonInStage(stage, "hello", helloFiles());
  assert.throws(() => wireStage(stage), (e: any) => e instanceof PlainRefusal && /wired in by hand/.test(e.message) && /branch-only/.test(e.message));
});

test("an installed add-ons list with an entry that can't be read is refused whole, never read around", () => {
  const { root } = installedAndStaged();
  const good = JSON.parse(readFileSync(listPath(root), "utf8"));
  const entry = good.addons[0];
  const broken: [string, any][] = [
    ["no checksum", { ...entry, sha256: undefined }],
    ["a checksum that isn't one", { ...entry, sha256: "xyz" }],
    ["no commit", { ...entry, commit: undefined }],
    ["no files", { ...entry, files: [] }],
    ["a file that climbs out", { ...entry, files: [{ path: "../x", sha256: "a".repeat(64) }] }],
    ["the same file twice", { ...entry, files: [entry.files[0], entry.files[0]] }],
    ["no name", { ...entry, name: " " }],
    ["a bad id", { ...entry, id: "../hello" }],
    ["the same add-on twice", entry],
    ["not an entry at all", "hello"],
  ];
  const data = temp("bwos-stage-data-");
  for (const [what, bad] of broken) {
    writeFileSync(listPath(root), JSON.stringify({ version: 1, addons: what === "the same add-on twice" ? [entry, bad] : [bad] }));
    assert.throws(() => readAddonList(root), /entry this OS can't read/, what);
    // an update doesn't take the lists as the catalog's wiring, and its check says it can't tell (never "nothing to check")
    assert.equal(listChanges(root, LISTS), "other", what);
    const pre = spawnSync(process.execPath, [CLI, "preflight", "--dir", root, "--ref", "HEAD", "--stage-parent", join(data, "stage")], { encoding: "utf8", env: { ...process.env, HOME: data }, timeout: 30_000 });
    assert.equal(pre.status, 5, `${what}: ${pre.stdout}`);
    assert.match(pre.stdout, /^check=inconclusive$/m);
    assert.doesNotMatch(pre.stdout, /nothing to check/);
  }
  writeFileSync(listPath(root), JSON.stringify(good));
  assert.equal(readAddonList(root).addons.length, 1);
});

test("hand-wired lines a change can't keep, or a list that's a link, stop a change in plain words before anything is staged live", () => {
  const root = fakeRoot();
  writeFileSync(join(root, "addons", "defs.ts"), LISTS["defs.ts"].replace("export const ADDON_DEFS", "const extra = 1;\nexport const ADDON_DEFS"));
  const stage = stageIn(temp("bwos-stage-data-"), "install-hello");
  copyCodeIntoStage(root, stage);
  putAddonInStage(stage, "hello", helloFiles());
  assert.throws(() => wireStage(stage), (e: any) => e instanceof PlainRefusal && /added by hand that can't be kept safely/.test(e.message));
  const root2 = fakeRoot();
  const stage2 = stageIn(temp("bwos-stage-data-"), "install-hello");
  copyCodeIntoStage(root2, stage2);
  putAddonInStage(stage2, "hello", helloFiles());
  const outside = join(temp("bwos-stage-outside-"), "server.ts");
  writeFileSync(outside, LISTS["server.ts"]);
  rmSync(join(stage2, "addons", "server.ts"));
  symlinkSync(outside, join(stage2, "addons", "server.ts"));
  assert.throws(() => wireStage(stage2), (e: any) => e instanceof PlainRefusal && /link to somewhere else/.test(e.message));
  assert.equal(readFileSync(outside, "utf8"), LISTS["server.ts"], "never written through");
});

test("staged copies are made only in a private folder, followed from a trusted folder: nothing shared, linked or someone else's", () => {
  // a shared, sticky, world-writable folder (like /tmp) as the folder it's made from
  const shared = temp("bwos-stage-shared-");
  chmodSync(shared, 0o1777);
  assert.throws(() => makeStageDir(shared, "stage", "x"), (e: any) => e instanceof PlainRefusal && /isn't private/.test(e.message));
  assert.ok(!existsSync(join(shared, "stage")), "nothing made there");
  // writable by everyone, without the sticky bit
  const open = temp("bwos-stage-open-");
  chmodSync(open, 0o707);
  assert.throws(() => makeStageDir(open, "stage", "x"), PlainRefusal);
  // writable by a group, even this user's own (a system that gives each user a group of its own, umask 002): refused
  const group = temp("bwos-stage-group-");
  chmodSync(group, 0o770);
  assert.throws(() => makeStageDir(group, "stage", "x"), PlainRefusal);
  assert.ok(!existsSync(join(group, "stage")));
  const group2 = temp("bwos-stage-group-");
  chmodSync(group2, 0o720);
  assert.throws(() => makeStageDir(group2, "stage", "x"), PlainRefusal);
  // the same for a folder on the way, not only the one it starts from
  const anchor = temp("bwos-stage-anchor-");
  mkdirSync(join(anchor, "cache"), { mode: 0o700 });
  chmodSync(join(anchor, "cache"), 0o770);
  assert.throws(() => makeStageDir(anchor, "cache/stage", "x"), PlainRefusal);
  assert.ok(!existsSync(join(anchor, "cache", "stage")));
  chmodSync(join(anchor, "cache"), 0o702);
  assert.throws(() => makeStageDir(anchor, "cache/stage", "x"), PlainRefusal);
  chmodSync(join(anchor, "cache"), 0o700);
  assert.equal(statSync(makeStageDir(anchor, "cache/stage", "x")).mode & 0o777, 0o700, "a private one is fine");
  // a folder on the way that's a link (even to a private folder of this user's): refused, never followed
  const anchor2 = temp("bwos-stage-anchor-");
  const target = temp("bwos-stage-target-");
  symlinkSync(target, join(anchor2, "cache"), "dir");
  assert.throws(() => makeStageDir(anchor2, "cache/stage", "x"), PlainRefusal);
  assert.ok(!existsSync(join(target, "stage")), "nothing made through the link");
  // the staging folder itself planted as a link
  const parent = temp("bwos-stage-parent-");
  symlinkSync(temp("bwos-stage-outside-"), join(parent, "stage"), "dir");
  assert.throws(() => makeStageDir(parent, "stage", "x"), PlainRefusal);
  // someone else's folder (the root of the disk)
  if (typeof process.getuid === "function" && process.getuid() !== 0) assert.throws(() => ensurePrivateDir("/", "bwos-never-made"), PlainRefusal);
  // names that climb out are refused outright
  for (const rel of ["", "..", "../x", "a/../b", "/abs", "a//b"]) assert.throws(() => ensurePrivateDir(anchor, rel), rel);
  // an existing staging folder that's too open is closed to its owner
  const ok = temp("bwos-stage-parent-");
  mkdirSync(join(ok, "stage"), { mode: 0o755 });
  chmodSync(join(ok, "stage"), 0o755);
  const stage = makeStageDir(ok, "stage", "x");
  assert.equal(statSync(join(ok, "stage")).mode & 0o777, 0o700);
  assert.equal(statSync(stage).mode & 0o777, 0o700);
  // the update's preflight makes its staged copy in the home folder only, followed from it the same way
  assert.doesNotMatch(readFileSync(CLI, "utf8"), /tmpdir\(\)/);
  const home = temp("bwos-stage-home-");
  const pre = spawnSync(process.execPath, [CLI, "preflight", "--dir", fakeRoot(), "--ref", "HEAD", "--stage-parent", join(temp("bwos-stage-elsewhere-"), "stage")], { encoding: "utf8", env: { ...process.env, HOME: home }, timeout: 30_000 });
  assert.equal(pre.status, 0, "nothing installed from the catalog: nothing to check");
});

test("a second guard after the change was kept, or one for another change, never undoes it", async () => {
  const { root, data, stage } = installedAndStaged();
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  noteBoot(data, ["branch-only", "hello"]);
  const { deps, restarts } = fakeDeps(() => 200);
  assert.equal(await superviseTxn(data, root, deps, txn.id), "committed");
  const kept = tree(root);
  const last = readLast(data);
  // a guard that was paused (or started twice) and only now gets to run: it finds the change kept and does nothing
  assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps, txn.id), "skipped");
  const late = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root, "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(late.stdout.trim(), "skipped");
  assert.deepEqual(tree(root), kept, "the kept change stays");
  assert.deepEqual(readLast(data), last);
  assert.deepEqual(restarts, []);

  // a guard for an earlier change, while a later one is waiting on its check, leaves the later one alone
  const stage2 = stageWithHello(root, helloFiles("3.0.0"), data);
  writeAddonListFile(listPath(stage2), { version: 1, addons: [listEntryFromStage(stage2, "hello", { commit: "e".repeat(40), sha256: "f".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" })] });
  const spec2 = switchSpec(root, stage2);
  spec2.items = spec2.items.filter((i) => i.live !== "dist");
  const t2 = applyTxn(data, root, prepareTxn(data, spec2));
  assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps, txn.id), "skipped");
  assert.equal(readTxn(data)!.id, t2.id);
  assert.equal(readTxn(data)!.state, "switched");

  // one guard at a time: while one holds the guard's lock (this process), another (its own process) does nothing, and
  // the server sees the one watching this change
  noteBoot(data, ["branch-only", "hello"]);
  let otherRan = "";
  let seenRunning: boolean | null = null;
  const slow: GuardDeps = { ...fakeDeps(() => 200).deps, sleep: async () => {
    if (otherRan) return;
    otherRan = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root, "--txn", t2.id], { encoding: "utf8", timeout: 30_000 }).stdout.trim();
    seenRunning = guardRunning(data, t2.id, () => true);
  } };
  assert.equal(guardRunning(data, t2.id), false);
  assert.equal(await superviseTxn(data, root, slow, t2.id), "committed");
  assert.equal(otherRan, "skipped");
  assert.equal(seenRunning, false, "a guard in the server's own process never counts as the guard it started");
  assert.equal(guardRunning(data, t2.id), false, "gone once it's done");
  assert.match(readFileSync(join(root, "addons", "hello", "addon.json"), "utf8"), /3\.0\.0/);
});

test("a guard started before the switch waits for the server's lock, then watches the switched change", async () => {
  const { root, data, stage } = installedAndStaged();
  const OLD = 2 ** 22 - 9, NEW = 2 ** 22 - 11;
  let switched = false;
  // the server holds the change lock from its staged copy through its switch
  let server = takeChangeLock(root);
  const txn = prepareTxn(data, switchSpec(root, stage, { oldPid: OLD } as Partial<Txn>));
  const { deps } = fakeDeps(() => 200);
  deps.alive = (pid) => (pid === OLD && !switched) || pid === NEW;
  let ticks = 0;
  const realSleep = deps.sleep;
  deps.sleep = async (ms) => {
    await realSleep(ms);
    if (++ticks === 3) {
      // the server switches the change, lets go of the lock, restarts, and the new one says what it loaded
      assert.equal(readTxn(data)!.state, "prepared", "the guard didn't touch it while the server held the lock");
      applyTxn(data, root, readTxn(data)!);
      server!();
      server = null;
      switched = true;
      writeFileSync(bootFile(data), JSON.stringify({ txn: txn.id, pid: NEW, at: new Date().toISOString(), addons: ["branch-only", "hello"] }));
    }
  };
  assert.equal(await superviseTxn(data, root, deps, txn.id), "committed");
  assert.match(readFileSync(join(root, "addons", "hello", "addon.json"), "utf8"), /2\.0\.0/);
});

test("a guard never puts back a change while its server holds the lock, not even when its wait runs out", async () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const server = takeChangeLock(root);
  const txn = prepareTxn(data, switchSpec(root, stage, { oldPid: process.pid } as Partial<Txn>));
  // the server is still switching (slow disk) when the guard's ten minutes are up
  assert.throws(() => applyTxn(data, root, txn, { after: stopAt(3, "placing") }), SimulatedStop);
  const mid = tree(root);
  const { deps, restarts } = fakeDeps(() => null);
  let waited = 0;
  const realSleep = deps.sleep;
  deps.sleep = async (ms) => { waited += ms; await realSleep(ms); };
  assert.equal(await superviseTxn(data, root, deps, txn.id), "skipped", "it gives up and leaves the change to whoever holds the lock");
  assert.ok(waited > APPLY_WINDOW_MS, "it waited out its window");
  assert.equal(readTxn(data)!.state, "prepared", "nothing put back under the server's feet");
  assert.deepEqual(tree(root), mid, "nothing moved");
  assert.deepEqual(restarts, []);
  assert.ok(existsSync(join(root, PENDING_MARKER)), "an update still can't start over it");
  // the server is gone without finishing (the operating system let go of its lock): the next start puts it back
  server!();
  assert.equal(recoverInterrupted(data, root), "recovered");
  assert.deepEqual(tree(root), before);
});

test("a put-back keeps updates out until the restart after it is done: the lock and the pending marker stay until then", async () => {
  const { root, data, stage } = installedAndStaged();
  const before = tree(root);
  const txn = applyTxn(data, root, prepareTxn(data, switchSpec(root, stage)));
  const { deps } = fakeDeps(() => 200);
  const seen: string[] = [];
  deps.probe = async () => null; // the new server never answers: put back
  let back = false;
  deps.restart = async () => {
    // mid-restart: the code is put back, but an update must still find the change pending and the lock held
    seen.push(`marker:${existsSync(join(root, PENDING_MARKER))}`, `lock:${changeLockHeld(root)}`, `state:${readTxn(data)!.state}`);
    back = true;
    return true;
  };
  const realProbe = deps.probe;
  deps.probe = async (url) => {
    if (back) { seen.push(`probe-after-restart:marker:${existsSync(join(root, PENDING_MARKER))}`); return 200; }
    return realProbe(url);
  };
  assert.equal(await superviseTxn(data, root, deps, txn.id), "rolled_back");
  assert.deepEqual(seen.slice(0, 4), ["marker:true", "lock:true", "state:rolled_back", "probe-after-restart:marker:true"]);
  assert.ok(!existsSync(join(root, PENDING_MARKER)), "cleared once the OS answered on its previous version");
  assert.equal(changeLockHeld(root), false, "and the lock let go");
  assert.deepEqual(tree(root), before);
});

test("the guard never keeps a change past its time, counted from the switch: a replacement gets no fresh window", async () => {
  // a replacement guard started long after the switch (the machine restarted): healthy now, but too late
  const a = installedAndStaged();
  const beforeA = tree(a.root);
  const ta = applyTxn(a.data, a.root, prepareTxn(a.data, switchSpec(a.root, a.stage)));
  const late = readTxn(a.data)!;
  late.switchedAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(txnFile(a.data), JSON.stringify(late));
  noteBoot(a.data, ["branch-only", "hello"]);
  const { deps } = fakeDeps(() => 200);
  assert.equal(await superviseTxn(a.data, a.root, deps, ta.id), "rolled_back");
  assert.deepEqual(tree(a.root), beforeA);
  assert.match(readLast(a.data)!.message, /didn't start cleanly in time/);

  // healthy just before the deadline, but still settling when it passes: not kept
  const b = installedAndStaged();
  const tb = applyTxn(b.data, b.root, prepareTxn(b.data, switchSpec(b.root, b.stage)));
  const near = readTxn(b.data)!;
  near.switchedAt = new Date(Date.now() - 9_500).toISOString(); // deadline 10 s, settle 1 s
  writeFileSync(txnFile(b.data), JSON.stringify(near));
  noteBoot(b.data, ["branch-only", "hello"]);
  assert.equal(await superviseTxn(b.data, b.root, fakeDeps(() => 200).deps, tb.id), "rolled_back");

  // the same, with its full window from the switch: kept
  const c = installedAndStaged();
  const tc = applyTxn(c.data, c.root, prepareTxn(c.data, switchSpec(c.root, c.stage)));
  noteBoot(c.data, ["branch-only", "hello"]);
  assert.equal(await superviseTxn(c.data, c.root, fakeDeps(() => 200).deps, tc.id), "committed");
});

test("the guard asks the host the OS listens on: ::1, localhost and 127.0.0.1 as written, any-address on loopback", async () => {
  assert.equal(healthUrlFor("", 4100), "http://127.0.0.1:4100/os/login");
  assert.equal(healthUrlFor(undefined, 4100), "http://127.0.0.1:4100/os/login");
  assert.equal(healthUrlFor("0.0.0.0", 4100), "http://127.0.0.1:4100/os/login");
  assert.equal(healthUrlFor("127.0.0.1", 4100), "http://127.0.0.1:4100/os/login");
  assert.equal(healthUrlFor("localhost", 4100), "http://localhost:4100/os/login");
  assert.equal(healthUrlFor("::", 4100), "http://[::1]:4100/os/login");
  assert.equal(healthUrlFor("::1", 4100), "http://[::1]:4100/os/login");
  assert.equal(healthUrlFor("[::1]", 4100), "http://[::1]:4100/os/login");
  assert.equal(healthUrlFor("100.64.0.7", 4100), "http://100.64.0.7:4100/os/login");
  // a server that listens on ::1 only is reached
  let asked = 0;
  const srv = createServer((_req, res) => { asked++; res.statusCode = 302; res.end(); });
  const port = await new Promise<number | null>((ok) => {
    srv.once("error", () => ok(null));
    srv.listen(0, "::1", () => ok((srv.address() as any).port));
  });
  if (port === null) return; // no IPv6 loopback on this machine
  try {
    assert.equal(await probeHttp(healthUrlFor("::1", port)), 302);
    assert.equal(await probeHttp(healthUrlFor("::", port)), 302);
    // Counted here, not by silence there: another test's server can have the same port number on 127.0.0.1.
    const before = asked;
    await probeHttp(healthUrlFor("127.0.0.1", port), 1_000);
    assert.equal(asked, before, "the IPv4 loopback isn't it");
  } finally {
    srv.close();
  }
});

/** A process that takes the change lock of `root` (server/catalog-txn.ts, as a server or update.sh's helper would),
 *  says "held" and holds it until it's killed. */
function lockHolder(root: string) {
  const code = `import { takeChangeLock } from ${JSON.stringify(join(REPO, "server", "catalog-txn.ts"))};
const r = takeChangeLock(${JSON.stringify(root)});
console.log(r ? "held" : "busy");
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  const said = new Promise<string>((ok) => child.stdout!.once("data", (b) => ok(String(b).trim())));
  return { child, said };
}

test("one lock for catalog changes and core updates: held by the process that took it, gone when that process is", async () => {
  const root = fakeRoot();
  const release = takeChangeLock(root);
  assert.ok(release);
  assert.equal(takeChangeLock(root), null, "a second change waits");
  assert.equal(changeLockHeld(root), true);
  const lockFile = join(realpathSync(root), CHANGE_LOCK);
  assert.ok(lstatSync(lockFile).isFile() && (statSync(lockFile).mode & 0o077) === 0, "a plain file of its own, private");
  release!();
  release!(); // twice is harmless
  assert.equal(changeLockHeld(root), false);
  assert.equal(lockHeld(lockFile), false);
  // held by another process: refused here, and the server's lock check sees it
  const h = lockHolder(root);
  assert.equal(await h.said, "held");
  assert.equal(takeChangeLock(root), null);
  assert.equal(changeLockHeld(root), true);
  // that process killed outright (no clean-up of its own): the lock is free at once, with nothing stale to take over
  h.child.kill("SIGKILL");
  await new Promise((ok) => h.child.once("exit", ok));
  const after = takeChangeLock(root);
  assert.ok(after, "free the moment its holder is gone");
  after!();
  // a lock that isn't a plain file (a link planted there, or an old-style folder) is refused, never followed or replaced
  rmSync(lockFile, { force: true });
  rmSync(`${lockFile}-journal`, { force: true });
  symlinkSync(join(temp("bwos-stage-outside-"), "lock"), lockFile);
  assert.throws(() => takeChangeLock(root), PlainRefusal);
  assert.equal(changeLockHeld(root), true, "one that can't be looked at safely counts as held");
  rmSync(lockFile);
  mkdirSync(lockFile);
  assert.throws(() => takeChangeLock(root), PlainRefusal);
  rmSync(lockFile, { recursive: true });

  // a server start tidies what a settled change left, never one still pending
  const { root: r2, data, stage } = installedAndStaged();
  const t = applyTxn(data, r2, prepareTxn(data, switchSpec(r2, stage)));
  tidyAfterChanges(r2, data);
  assert.ok(leftovers(r2).length > 0, "pending: left alone");
  commitTxn(data, r2, t);
  // a stop part-way through its clean-up left some of what it put aside, and its marker
  mkdirSync(join(r2, "addons", `.catalog-swap-${t.id}-0-old`));
  writeFileSync(join(r2, ".bwos-catalog-pending"), `${t.id}\n`);
  // not while someone holds the lock (they tidy their own)
  holding(r2, () => tidyAfterChanges(r2, data));
  assert.ok(existsSync(join(r2, ".bwos-catalog-pending")), "left while the lock is held");
  // and another OS's change in the same folder (its own data, its own id) is under way
  mkdirSync(join(r2, "addons", ".catalog-swap-20261208000000-deadbeef-0-old"));
  tidyAfterChanges(r2, data);
  assert.deepEqual(leftovers(r2), ["addons/.catalog-swap-20261208000000-deadbeef-0-old"], "only its own leftovers go");
  writeFileSync(join(r2, ".bwos-catalog-pending"), "20261208000000-deadbeef\n");
  tidyAfterChanges(r2, data);
  assert.ok(existsSync(join(r2, ".bwos-catalog-pending")), "another change's marker stays");
  // a test server (its own data, nothing pending) never tidies this folder
  tidyAfterChanges(r2, temp("bwos-stage-data-"));
  assert.ok(existsSync(join(r2, ".bwos-catalog-pending")));
});

test("two takers at once never both hold the change lock, even racing for one whose holder was just killed", async () => {
  const root = fakeRoot();
  const log = join(temp("bwos-stage-race-"), "log");
  writeFileSync(log, "");
  const go = join(temp("bwos-stage-race-"), "go");
  // each taker waits for the same moment, then tries (waiting up to 20 s), and while it holds the lock writes "in",
  // pauses and writes "out": two holders at once would show as two "in"s in a row
  const taker = (n: number) => {
    const code = `import { appendFileSync, existsSync } from "node:fs";
import { takeChangeLock } from ${JSON.stringify(join(REPO, "server", "catalog-txn.ts"))};
while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 2));
const release = takeChangeLock(${JSON.stringify(root)}, 20000);
if (!release) { appendFileSync(${JSON.stringify(log)}, "none ${n}\\n"); process.exit(0); }
appendFileSync(${JSON.stringify(log)}, "in ${n}\\n");
const until = Date.now() + 40; while (Date.now() < until) {}
appendFileSync(${JSON.stringify(log)}, "out ${n}\\n");
release();`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "inherit"] });
    return new Promise<number | null>((ok) => child.once("exit", (c) => ok(c)));
  };
  // the lock's last holder was killed outright (the case a stale-lock takeover used to race on)
  const h = lockHolder(root);
  assert.equal(await h.said, "held");
  const N = 8;
  const done = Array.from({ length: N }, (_, n) => taker(n));
  await new Promise((r) => setTimeout(r, 300)); // every taker is up and waiting for the moment
  h.child.kill("SIGKILL");
  writeFileSync(go, "");
  assert.deepEqual(await Promise.all(done), Array(N).fill(0));
  const lines = readFileSync(log, "utf8").trim().split("\n");
  assert.equal(lines.filter((l) => l.startsWith("in ")).length, N, `every taker had its turn: ${lines.join(", ")}`);
  for (let i = 0; i < lines.length; i += 2) {
    const n = lines[i].split(" ")[1];
    assert.deepEqual([lines[i], lines[i + 1]], [`in ${n}`, `out ${n}`], `one holder at a time: ${lines.join(", ")}`);
  }
  assert.equal(changeLockHeld(root), false);
});

test("the smoke run loads an add-on that reads the OS's config and data folder (the real core, a full throwaway config)", async () => {
  const data = temp("bwos-stage-data-");
  const stage = stageIn(data, "smoke-config");
  copyCodeIntoStage(REPO, stage);
  putAddonInStage(stage, "probe", new Map(Object.entries({
    "addon.json": JSON.stringify({ id: "probe", name: "Probe", version: "1.0.0", description: "Reads config.", entry: { defs: "addon.ts", server: "server.ts" } }),
    // its switch reads the config when asked (the server loads it while the config itself is loading)
    "addon.ts": "import { DATA, config } from '../../server/config.ts';\nexport default { id: 'probe', title: 'Probe', where: () => [DATA, config.library.root] };\n",
    // its server part reads the data folder and the library as it loads
    "server.ts": "import { DATA, config, ROOT } from '../../server/config.ts';\nimport { join } from 'node:path';\nconst where = join(DATA, 'probe');\nconst lib = config.library.root;\nif (!where || !lib || !ROOT) throw new Error('no config');\nexport default { id: 'probe', mount() { return [where, lib, config.port]; } };\n",
  }).map(([k, v]) => [k, Buffer.from(v, "utf8")])));
  wireStage(stage);
  const lines: string[] = [];
  const r = await checkStage(stage, { steps: ["smoke"], present: ["probe"], cli: CLI, log: (l) => lines.push(l) });
  const expectedSwitches = (ADDON_DEFS as readonly AddonDef[]).flatMap((a) => a.features ?? []).map((f) => ({
    id: f.id,
    default: f.default,
    ...(f.needs ? { needs: f.needs } : {}),
    ...((f as { locked?: boolean }).locked ? { locked: true } : {}),
    ...(f.after ? { after: f.after } : {}),
  }));
  assert.deepEqual(r, { ok: true, switches: expectedSwitches }, lines.join("\n"));
  removeStage(stage);
});
