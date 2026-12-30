// Catalog add-on installs through a real server (server/catalog.ts with BWOS_CATALOG_NO_BUILD: the smoke run in the
// staged copy, the switch with what it puts aside and the list of installed add-ons, without a build or a restart), and
// the health check against a real server after a restart (its boot stamp, then catalog-cli guard against /os/login):
//   - a staged install of a good add-on switches in, wires it, lists it, and reports it in plain words
//   - an add-on that doesn't load in the staged copy is refused (422) and the live OS is byte-identical
//   - files changed after install show as a plain problem; removal goes through the same staged path
//   - while a change is still being checked, or an update (or another change) holds the shared lock, add-on changes
//     wait and the screen says so
//   - a change whose guard can't be started outside the OS's service isn't made (503), nothing touched
//   - a change interrupted before its switch finished is put back when the OS starts (server/start.ts), before
//     anything loads: even a removal whose add-on folder was already put aside while the lists still import it, which
//     stops the server alone (node server/index.ts) before any of its code runs; a server started without that step
//     puts it back as it loads, but refuses add-on changes
//   - an add-on folder that's a link is refused in plain words (never quietly dropped)
//   - a real server writes its boot stamp; the guard keeps a change it started cleanly with, and puts back one whose
//     server came up without the add-ons it should have
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import {
  copyCodeIntoStage, dropAddonFromStage, LIST_FILES, LIST_NAME, listEntryFromStage, listPath, makeStageDir, putAddonInStage, wireStage, writeAddonListFile,
} from "../server/catalog-addons.ts";
import { computeBundleSha256, type PinnedFile } from "../server/catalog.ts";
import { applyTxn, changeLockHeld, prepareTxn, readLast, readTxn, SimulatedStop, STAGE_REL } from "../server/catalog-txn.ts";
import { client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "server", "catalog-cli.ts");
const servers: ChildProcess[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of servers) await stop(s);
  for (const fn of cleanups) await fn();
});

const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
const GONE_PID = 2 ** 22 - 7;
const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

function pinned(path: string, files: Record<string, string>) {
  const list: PinnedFile[] = Object.entries(files).map(([rel, body]) => ({ path: rel, sha256: sha256(Buffer.from(body, "utf8")) }));
  const served: Record<string, Buffer> = {};
  for (const [rel, body] of Object.entries(files)) served[`/${path}/${rel}`] = Buffer.from(body, "utf8");
  return { files: list, sha256: computeBundleSha256(list), served };
}

const manifest = (id: string, name: string) => JSON.stringify({
  id, name, version: "1.0.0", description: `${name} for the test.`, author: "Bruce Works", category: "Starter", verified: true,
  entry: { defs: "addon.ts", client: "client.ts", server: "server.ts" },
});

function catalogFixture() {
  const hello = pinned("addons/hello", {
    "addon.json": manifest("hello", "Hello Starter"),
    "addon.ts": "export default { id: 'hello' };\n",
    "client.ts": "export default { id: 'hello' };\n",
    "server.ts": "export default { id: 'hello', mount() {} };\n",
  });
  // official, pinned and lint-clean, but its definition doesn't load (it imports a file it doesn't ship)
  const broken = pinned("addons/broken-starter", {
    "addon.json": manifest("broken-starter", "Broken Starter"),
    "addon.ts": "import { gone } from './gone.ts';\nexport default { id: 'broken-starter', gone };\n",
    "client.ts": "export default { id: 'broken-starter' };\n",
    "server.ts": "export default { id: 'broken-starter', mount() {} };\n",
  });
  const entry = (id: string, name: string, p: ReturnType<typeof pinned>) => ({
    id, name, description: `${name}.`, author: "Bruce Works", version: "1.0.0", category: "Starter", official: true,
    commit: COMMIT, sha256: p.sha256, permissions: [], path: `addons/${id}`, files: p.files,
  });
  const doc = { version: 1, updatedAt: "2026-12-08T00:00:00Z", skins: [], addons: [entry("hello", "Hello Starter", hello), entry("broken-starter", "Broken Starter", broken)] };
  return {
    digests: { hello: hello.sha256, broken: broken.sha256 },
    files: { "/catalog.json": Buffer.from(JSON.stringify(doc)), ...hello.served, ...broken.served } as Record<string, Buffer>,
  };
}

async function catalogServer(files: Record<string, Buffer>) {
  const srv = createServer((req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (!Object.hasOwn(files, u.pathname)) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": u.pathname.endsWith(".json") ? "application/json" : "application/octet-stream" }).end(files[u.pathname]);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}

/** An OS's code to install into: a branch add-on of its own and the four lists. */
function fakeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "bwos-catalog-install-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "addons", "branch-only"), { recursive: true });
  writeFileSync(join(dir, "addons", "branch-only", "addon.ts"), "export default { id: 'branch-only' };\n");
  writeFileSync(join(dir, "addons", "defs.ts"), `import type { AddonDef } from "../src/lib/addon.ts";\nimport branchOnly from "./branch-only/addon.ts";\nexport const ADDON_DEFS = [\n  branchOnly,\n] as const satisfies readonly AddonDef[];\n`);
  writeFileSync(join(dir, "addons", "client.ts"), `import type { AddonClient } from "../src/lib/addon.ts";\nexport const ADDON_CLIENTS = [\n] as const satisfies readonly AddonClient[];\n`);
  writeFileSync(join(dir, "addons", "ui.ts"), `import type { AddonUi } from "../src/lib/addon-ui.ts";\nexport const ADDON_UIS: readonly AddonUi[] = [\n];\n`);
  writeFileSync(join(dir, "addons", "server.ts"), `import type { ServerAddon } from "../server/addon-kit.ts";\nexport const SERVER_ADDONS: readonly ServerAddon[] = [\n];\n`);
  return dir;
}

/** Every path under `dir` with what it holds; the change lock's own file (made once and kept) isn't part of a change. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (cur: string) => {
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, e.name);
      if (cur === dir && (e.name === ".bwos-change.lock" || e.name === ".bwos-change.lock-journal")) continue;
      if (e.isSymbolicLink()) out[relative(dir, p)] = `link:${readlinkSync(p)}`;
      else if (e.isDirectory()) { out[relative(dir, p)] = "dir"; walk(p); }
      else out[relative(dir, p)] = sha256(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

function assertPlain(message: string) {
  assert.doesNotMatch(message, /[0-9a-f]{7,}|Error|errno|ENOENT|stack|exit code|addons\/|\.ts\b|[{}<>`]/i, `plain words only: ${message}`);
}

/** What a switch leaves beside what it switched, its pending marker, and the shared lock if it's still held (none once
 *  it's settled). */
function leftovers(repo: string): string[] {
  return [
    ...readdirSync(repo).filter((n) => n.startsWith(".catalog-swap-") || n === ".bwos-catalog-pending"),
    ...readdirSync(join(repo, "addons")).filter((n) => n.startsWith(".catalog-swap-")),
    ...(changeLockHeld(repo) ? ["the change lock is held"] : []),
  ];
}

/** A process holding the change lock of `repo` (as update.sh's helper or another server would) until it's killed. */
async function lockHolder(repo: string) {
  const code = `import { takeChangeLock } from ${JSON.stringify(join(REPO, "server", "catalog-txn.ts"))};
console.log(takeChangeLock(${JSON.stringify(repo)}) ? "held" : "busy");
setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  cleanups.push(() => { child.kill("SIGKILL"); });
  assert.equal(await new Promise<string>((ok) => child.stdout!.once("data", (b) => ok(String(b).trim()))), "held");
  return child;
}

/** An OS started the way every launcher starts it (server/start.ts), installs from a local test catalog allowed. */
async function osWithAddons(repo: string, catalogUrl: string, env: Record<string, string> = { BWOS_CATALOG_NO_BUILD: "1" }) {
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
  const srv = await start(box, { BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_REPO_ROOT: repo, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", ...env }, REPO, "server/start.ts");
  servers.push(srv);
  return { box, api: client(box) };
}

test("add-ons install through a staged copy: a good one switches in and is listed, a broken one is refused with live untouched", async () => {
  const fx = catalogFixture();
  const repo = fakeRepo();
  const { box, api } = await osWithAddons(repo, await catalogServer(fx.files));
  const first = (await api.get("/os/api/catalog")).data;
  assert.equal(first.canInstallAddons, true);
  assert.equal(first.lastAddonChange, null);

  // 1. a broken add-on is refused after its staged check; the live code is byte-identical and nothing is listed
  const before = tree(repo);
  const refused = await api.post("/os/api/catalog/addons/install", { id: "broken-starter", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.broken });
  assert.equal(refused.status, 422);
  assert.equal(refused.data.error, "Broken Starter wasn't installed because it didn't load cleanly in a test copy of your OS. Nothing on your OS was changed.");
  assertPlain(refused.data.error);
  assert.deepEqual(tree(repo), before, "a refused install leaves the live code byte-identical");
  const afterRefusal = (await api.get("/os/api/catalog")).data;
  assert.equal(afterRefusal.lastAddonChange.state, "refused");
  assert.equal(afterRefusal.lastAddonChange.message, refused.data.error);
  assert.equal(afterRefusal.addons.find((a: any) => a.id === "broken-starter").installed, false);
  const stageParent = join(box.dir, "data", "catalog-addons", "stage");
  assert.deepEqual(existsSync(stageParent) ? readdirSync(stageParent) : [], [], "the staged copy is thrown away");

  // 2. a good add-on: staged, smoke-run, switched in, wired and listed
  const ok = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.restarting, false);
  assert.ok(existsSync(join(repo, "addons", "hello", "server.ts")));
  assert.match(readFileSync(join(repo, "addons", "hello", ".gitignore"), "utf8"), /^\*$/m, "the add-on's folder keeps itself out of git");
  const defs = readFileSync(join(repo, "addons", "defs.ts"), "utf8");
  assert.ok(defs.includes("./hello/addon.ts") && defs.includes("./branch-only/addon.ts"));
  assert.ok(readFileSync(join(repo, "addons", "server.ts"), "utf8").includes("./hello/server.ts"));
  const list = JSON.parse(readFileSync(join(repo, "addons", ".catalog.json"), "utf8"));
  assert.equal(list.version, 1);
  assert.deepEqual(list.addons.map((a: any) => [a.id, a.name, a.version, a.commit, a.sha256]), [["hello", "Hello Starter", "1.0.0", COMMIT, fx.digests.hello]]);
  assert.deepEqual(list.addons[0].files.map((f: any) => f.path).sort(), [".gitignore", "addon.json", "addon.ts", "client.ts", "server.ts"]);
  const installed = (await api.get("/os/api/catalog")).data;
  const card = installed.addons.find((a: any) => a.id === "hello");
  assert.equal(card.installed, true);
  assert.equal(card.installedBy, "catalog");
  assert.equal(card.problem, null);
  assert.deepEqual([installed.lastAddonChange.state, installed.lastAddonChange.message], ["ok", "Hello Starter is installed."]);
  assert.equal(existsSync(join(box.dir, "data", "catalog-addons", "txn.json")) && JSON.parse(readFileSync(join(box.dir, "data", "catalog-addons", "txn.json"), "utf8")).state, "committed");
  assert.deepEqual(leftovers(repo), [], "a kept change leaves nothing beside what it switched, and lets go of the lock");
  assert.deepEqual(readdirSync(join(box.dir, "data", "catalog-addons", "stage")), [], "its staged copy goes");

  // 3. files changed after install show as a plain problem on its card
  writeFileSync(join(repo, "addons", "hello", "client.ts"), "export default { id: 'hello', edited: true };\n");
  const tampered = (await api.get("/os/api/catalog")).data.addons.find((a: any) => a.id === "hello");
  assert.equal(tampered.problem, "Hello Starter's files were changed after it was installed.");

  // 4. removal goes through the same staged check and switch
  const removed = await api.del("/os/api/catalog/addons/hello");
  assert.equal(removed.status, 200, JSON.stringify(removed.data));
  assert.ok(!existsSync(join(repo, "addons", "hello")));
  assert.ok(!readFileSync(join(repo, "addons", "defs.ts"), "utf8").includes("./hello/"));
  assert.ok(readFileSync(join(repo, "addons", "defs.ts"), "utf8").includes("./branch-only/addon.ts"));
  assert.deepEqual(JSON.parse(readFileSync(join(repo, "addons", ".catalog.json"), "utf8")).addons, []);
  assert.equal((await api.get("/os/api/catalog")).data.lastAddonChange.message, "Hello Starter was removed.");
  assert.equal((await api.del("/os/api/catalog/addons/branch-only")).status, 409, "a branch's own add-on is never the catalog's to remove");
});

test("while a change is still being checked after its restart, add-on changes wait and the screen says so", async () => {
  const fx = catalogFixture();
  const repo = fakeRepo();
  const { box, api } = await osWithAddons(repo, await catalogServer(fx.files));
  const dir = join(box.dir, "data", "catalog-addons");
  mkdirSync(dir, { recursive: true, mode: 0o700 }); // private, as the OS makes it (ensurePrivateDir), whatever the umask
  writeFileSync(join(dir, "txn.json"), JSON.stringify({
    version: 2, id: "20261208000000-aaaaaaaa", action: "install", addon: { id: "hello", name: "Hello Starter" }, root: realpathSync(repo),
    stage: null, state: "switched", at: new Date().toISOString(), switchedAt: new Date().toISOString(), oldPid: GONE_PID,
    health: { url: null, unit: null, deadlineMs: 1000, settleMs: 0 }, expect: { present: [], absent: [] },
    items: [{ live: "addons/hello", kind: "dir", next: true, had: false, phase: "switched" }],
  }));
  const view = (await api.get("/os/api/catalog")).data;
  assert.equal(view.canInstallAddons, false);
  assert.equal(view.whyNoAddons, "Your last add-on change is still being checked or put back. Try again in a minute.");
  assert.equal(view.lastAddonChange.state, "checking");
  assert.equal(view.lastAddonChange.message, "Checking that your OS started cleanly with Hello Starter. If it didn't, everything is put back on its own.");
  const before = tree(repo);
  const r = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(r.status, 409);
  assertPlain(r.data.error);
  assert.deepEqual(tree(repo), before);
});

/** A switched change waiting on its check, written before the server starts (as a server that just switched leaves it):
 *  hello's folder switched in, with the folder it replaced put aside beside it. */
function seedSwitched(box: Box, repo: string, present: string[]) {
  const dir = join(box.dir, "data", "catalog-addons");
  mkdirSync(dir, { recursive: true, mode: 0o700 }); // private, as the OS makes it (ensurePrivateDir), whatever the umask
  const id = "20261208000000-bbbbbbbb";
  mkdirSync(join(repo, "addons", "hello"), { recursive: true });
  writeFileSync(join(repo, "addons", "hello", "new.txt"), "the change\n");
  mkdirSync(join(repo, "addons", `.catalog-swap-${id}-0-old`));
  writeFileSync(join(repo, "addons", `.catalog-swap-${id}-0-old`, "old.txt"), "what it had\n");
  const stage = join(dir, "stage", id); // bound to the change by its id, as prepareTxn leaves it
  mkdirSync(stage, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "txn.json"), JSON.stringify({
    version: 2, id, action: "install", addon: { id: "hello", name: "Hello Starter" }, root: realpathSync(repo),
    stage: realpathSync(stage), state: "switched", at: new Date().toISOString(), switchedAt: new Date().toISOString(), oldPid: GONE_PID,
    health: { url: `${box.base}/os/login`, unit: null, deadlineMs: 20_000, settleMs: 300 }, expect: { present, absent: [] },
    items: [{ live: "addons/hello", kind: "dir", next: true, had: true, phase: "switched" }],
  }));
  return { dir, id };
}

test("after a restart the real server writes its boot stamp, and the guard keeps or puts back the change by it", async () => {
  // (a local catalog, so nothing here asks the real one)
  const catalogUrl = await catalogServer(catalogFixture().files);
  const env = (repo: string) => ({ BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_REPO_ROOT: repo, BWOS_CATALOG_NO_BUILD: "1" });
  // the server starts cleanly with what it should have: the guard keeps the change
  const good = await sandbox();
  const goodRepo = fakeRepo();
  const { dir: goodDir, id } = seedSwitched(good, goodRepo, []);
  servers.push(await start(good, env(goodRepo), REPO, "server/start.ts"));
  const boot = JSON.parse(readFileSync(join(goodDir, "boot.json"), "utf8"));
  assert.equal(boot.txn, id);
  assert.ok(Number.isInteger(boot.pid) && boot.pid !== GONE_PID);
  const kept = spawnSync(process.execPath, [CLI, "guard", "--data", join(good.dir, "data"), "--root", goodRepo, "--txn", id], { encoding: "utf8", timeout: 60_000 });
  assert.equal(kept.stdout.trim(), "committed", kept.stderr);
  const okLast = JSON.parse(readFileSync(join(goodDir, "last.json"), "utf8"));
  assert.deepEqual([okLast.state, okLast.message], ["ok", "Hello Starter is installed and your OS started cleanly with it."]);
  assert.ok(!existsSync(join(goodDir, "boot.json")) && !existsSync(join(goodDir, "stage", id)));
  assert.deepEqual(leftovers(goodRepo), [], "what was put aside goes");
  assert.equal(readFileSync(join(goodRepo, "addons", "hello", "new.txt"), "utf8"), "the change\n");
  assert.equal((await client(good).get("/os/api/catalog")).data.lastAddonChange.state, "ok");

  // the server starts, but without the add-on it should have loaded: the guard puts the change back
  const bad = await sandbox();
  const badRepo = fakeRepo();
  const { dir: badDir } = seedSwitched(bad, badRepo, ["hello"]);
  servers.push(await start(bad, env(badRepo), REPO, "server/start.ts"));
  assert.ok(existsSync(join(badDir, "boot.json")));
  const undone = spawnSync(process.execPath, [CLI, "guard", "--data", join(bad.dir, "data"), "--root", badRepo, "--txn", id], { encoding: "utf8", timeout: 60_000 });
  assert.equal(undone.stdout.trim(), "rolled_back", undone.stderr);
  assert.equal(readFileSync(join(badRepo, "addons", "hello", "old.txt"), "utf8"), "what it had\n", "the folder it replaced is back");
  assert.ok(!existsSync(join(badRepo, "addons", "hello", "new.txt")));
  assert.deepEqual(leftovers(badRepo), []);
  const view = (await client(bad).get("/os/api/catalog")).data;
  assert.equal(view.lastAddonChange.state, "rolled_back");
  assert.match(view.lastAddonChange.message, /^Installing Hello Starter was undone because your OS started without loading the add-ons it should have\. Everything was put back the way it was\./);
  assertPlain(view.lastAddonChange.message);
});

test("an OS update (or another add-on change) holding the shared lock makes an add-on change wait, nothing touched", async () => {
  const fx = catalogFixture();
  const repo = fakeRepo();
  const { api } = await osWithAddons(repo, await catalogServer(fx.files));
  const holder = await lockHolder(repo);
  const before = tree(repo);
  assert.equal((await api.get("/os/api/catalog")).data.canInstallAddons, true, "an OS start sees no change pending");
  const r = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "An OS update or another add-on change is running. Try again when it's finished.");
  assert.equal(r.data.plain, true, "the server marks its own words as plain");
  assert.deepEqual(tree(repo), before);
  // its holder killed outright: the operating system let go of the lock, so the change goes ahead, letting go of it after
  holder.kill("SIGKILL");
  await new Promise((ok) => holder.once("exit", ok));
  const ok = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(leftovers(repo), []);
});

test("a change whose guard can't be started outside the OS's service isn't made: 503 in plain words, nothing touched", async () => {
  const fx = catalogFixture();
  const repo = fakeRepo();
  // a real restart would follow (no BWOS_CATALOG_NO_BUILD); the smoke run only, and a guard that can't start
  const { box, api } = await osWithAddons(repo, await catalogServer(fx.files), { BWOS_CATALOG_TEST_STEPS: "smoke", BWOS_CATALOG_GUARD_START: "fail" });
  const before = tree(repo);
  const r = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(r.status, 503);
  assert.equal(r.data.error, "Hello Starter wasn't installed because the check that watches the restart couldn't be started. Nothing on your OS was changed.");
  assertPlain(r.data.error);
  assert.deepEqual(tree(repo), before, "nothing switched, nothing left beside it, the lock let go");
  const txn = JSON.parse(readFileSync(join(box.dir, "data", "catalog-addons", "txn.json"), "utf8"));
  assert.equal(txn.state, "rolled_back");
  assert.ok(txn.items.every((i: any) => i.phase === "restored" || i.phase === "waiting"));
  const view = (await api.get("/os/api/catalog")).data;
  assert.equal(view.canInstallAddons, true, "a later change can go ahead");
  assert.deepEqual([view.lastAddonChange.state, view.lastAddonChange.message], ["refused", r.data.error]);
  assert.ok((await api.get("/os/api/health")).status === 200, "the OS kept running");
});

/** An OS's data with a change of hello into `repo` interrupted after item 1's switch (the server died there). */
function interruptedInstall(box: Box, repo: string) {
  const data = join(box.dir, "data");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const stage = makeStageDir(data, STAGE_REL, "install-hello");
  copyCodeIntoStage(repo, stage);
  putAddonInStage(stage, "hello", new Map(Object.entries({
    "addon.json": JSON.stringify({ id: "hello", name: "Hello Starter", version: "1.0.0", description: "x", entry: { defs: "addon.ts" } }),
    "addon.ts": "export default { id: 'hello' };\n",
  }).map(([k, v]) => [k, Buffer.from(v)])));
  wireStage(stage);
  const txn = prepareTxn(data, {
    action: "install", addon: { id: "hello", name: "Hello Starter" }, root: repo, stage, oldPid: GONE_PID,
    health: { url: null, unit: null, deadlineMs: 1000, settleMs: 0 }, expect: { present: ["hello"], absent: [] },
    items: [
      { live: "addons/hello", kind: "dir", next: join(stage, "addons", "hello") },
      ...["defs.ts", "client.ts", "ui.ts", "server.ts"].map((f) => ({ live: `addons/${f}`, kind: "file" as const, next: join(stage, "addons", f) })),
    ],
  });
  assert.throws(() => applyTxn(data, repo, txn, { after: (i, p) => { if (i === 1 && p === "switched") throw new SimulatedStop(); } }), SimulatedStop);
  assert.ok(existsSync(join(repo, "addons", "hello")));
  return data;
}

test("a change interrupted before its switch finished is put back when the OS starts, and the screen says so", async () => {
  const fx = catalogFixture();
  const catalogUrl = await catalogServer(fx.files);
  const env = (repo: string) => ({ BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_REPO_ROOT: repo, BWOS_CATALOG_NO_BUILD: "1" });
  // started the usual way (server/start.ts): put back before anything loads
  const repo = fakeRepo();
  const before = tree(repo);
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
  interruptedInstall(box, repo);
  const srv = await start(box, env(repo), REPO, "server/start.ts");
  servers.push(srv);
  assert.deepEqual(tree(repo), before, "put back exactly as the OS started");
  assert.match(logOf(srv), /an add-on change that was stopped part-way was put back before the OS loaded/);
  const view = (await client(box).get("/os/api/catalog")).data;
  assert.deepEqual([view.lastAddonChange.state, view.lastAddonChange.message], ["rolled_back", "Installing Hello Starter was stopped part-way, so everything was put back the way it was."]);
  assert.equal(view.canInstallAddons, true);

  // started without that step (node server/index.ts by hand): the server puts it back as it loads, but add-on changes
  // stay refused until it's started the usual way
  const repo2 = fakeRepo();
  const before2 = tree(repo2);
  const box2 = await sandbox();
  configure(box2, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
  interruptedInstall(box2, repo2);
  servers.push(await start(box2, env(repo2)));
  assert.deepEqual(tree(repo2), before2);
  const view2 = (await client(box2).get("/os/api/catalog")).data;
  assert.equal(view2.canInstallAddons, false);
  assert.equal(view2.whyNoAddons, "Your OS was started in a way that skips its add-on safety step, so add-ons can't be installed or removed until it's started the usual way. Skins can be installed and switched live here anytime.");
  const refused = await client(box2).post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.error, view2.whyNoAddons);
  assert.deepEqual(tree(repo2), before2);
});

test("the OS's own start makes a missing data folder private (700) under Ubuntu's umask (002), and leaves one that's there alone", () => {
  const base = mkdtempSync(join(tmpdir(), "bwos-boot-data-"));
  const root = join(base, "os");
  mkdirSync(join(root, "addons"), { recursive: true, mode: 0o700 });
  const BOOT = join(REPO, "server", "catalog-boot.ts");
  const boot = (data: string) => {
    const code = `import { mkdirSync } from "node:fs";
mkdirSync(${JSON.stringify(join(base, "control-"))} + Math.random().toString(16).slice(2));
const m = await import(${JSON.stringify(BOOT)});
console.log(m.recoverBeforeLoad());`;
    const r = spawnSync("/bin/sh", ["-c", 'umask 0002 && exec "$0" --input-type=module -e "$1"', process.execPath, code], {
      encoding: "utf8", timeout: 30_000, env: { ...process.env, BWOS_DATA: data, BWOS_CATALOG_REPO_ROOT: root },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "none");
  };
  const mode = (p: string) => statSync(p).mode & 0o777;
  // missing, with a missing folder above it too: both made 700 (a folder made without a mode comes out 775 there)
  boot(join(base, "share", "data"));
  const control = readdirSync(base).find((n) => n.startsWith("control-"))!;
  assert.equal(mode(join(base, control)), 0o775, "the umask was 002");
  assert.equal(mode(join(base, "share", "data")), 0o700);
  assert.equal(mode(join(base, "share")), 0o700);
  // one that's there is left exactly as it is: never closed up behind its owner's back
  const open = join(base, "open-data");
  mkdirSync(open);
  chmodSync(open, 0o775);
  boot(open);
  assert.equal(mode(open), 0o775);
  // a link is never followed to make or change anything
  const target = join(base, "elsewhere");
  mkdirSync(target);
  chmodSync(target, 0o755);
  symlinkSync(target, join(base, "linked-data"));
  boot(join(base, "linked-data"));
  assert.equal(mode(target), 0o755);
  symlinkSync(join(base, "nowhere"), join(base, "dangling-data"));
  boot(join(base, "dangling-data"));
  assert.ok(!existsSync(join(base, "nowhere")), "nothing made through a link that leads nowhere");
  rmSync(base, { recursive: true, force: true });
});

test("a removal interrupted after the add-on's folder was put aside: the server alone can't load, the OS's own start puts it back first", async () => {
  // a copy of this OS's real code (node_modules linked), with hello installed from the catalog and wired into its lists
  const os = mkdtempSync(join(tmpdir(), "bwos-catalog-boot-"));
  cleanups.push(() => rmSync(os, { recursive: true, force: true }));
  copyCodeIntoStage(REPO, os);
  putAddonInStage(os, "hello", new Map(Object.entries({
    "addon.json": JSON.stringify({ id: "hello", name: "Hello Starter", version: "1.0.0", description: "x", entry: { server: "server.ts" } }),
    "server.ts": "export default { id: 'hello' };\n",
  }).map(([k, v]) => [k, Buffer.from(v)])));
  wireStage(os);
  writeAddonListFile(listPath(os), { version: 1, addons: [listEntryFromStage(os, "hello", { commit: COMMIT, sha256: "b".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" })] });
  assert.ok(readFileSync(join(os, "addons", "server.ts"), "utf8").includes("./hello/server.ts"));
  const box = await sandbox();
  const data = join(box.dir, "data");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  // the removal, staged and written down the way the server makes it
  const stage = makeStageDir(data, STAGE_REL, "remove-hello");
  copyCodeIntoStage(os, stage);
  dropAddonFromStage(stage, "hello");
  wireStage(stage);
  writeAddonListFile(listPath(stage), { version: 1, addons: [] });
  const txn = prepareTxn(data, {
    action: "remove", addon: { id: "hello", name: "Hello Starter" }, root: os, stage, oldPid: GONE_PID,
    health: { url: null, unit: null, deadlineMs: 1000, settleMs: 0 }, expect: { present: [], absent: ["hello"] },
    items: [
      { live: "addons/hello", kind: "dir", next: null },
      ...LIST_FILES.map((f) => ({ live: `addons/${f}`, kind: "file" as const, next: join(stage, "addons", f) })),
      { live: `addons/${LIST_NAME}`, kind: "file", next: listPath(stage) },
    ],
  });
  // the server died right after hello's folder was put aside, before any list changed
  assert.throws(() => applyTxn(data, os, txn, { after: (i, p) => { if (i === 0 && p === "saving") throw new SimulatedStop(); } }), SimulatedStop);
  const before = tree(join(os, "addons"));
  assert.ok(!existsSync(join(os, "addons", "hello")), "hello's folder is put aside");
  assert.ok(readFileSync(join(os, "addons", "server.ts"), "utf8").includes("./hello/server.ts"), "the lists still import it");

  // the server alone (node server/index.ts): Node resolves the add-on's import before any of the server's code runs,
  // so it stops before it could put anything back
  await assert.rejects(start(box, { BWOS_CATALOG_NO_BUILD: "1" }, os, "server/index.ts"), /ERR_MODULE_NOT_FOUND/);
  assert.equal(readTxn(data)!.state, "prepared", "nothing was put back");
  assert.deepEqual(tree(join(os, "addons")), before);

  // the OS's own start (server/start.ts): put back before anything loads, then the server starts with hello in place
  const srv = await start(box, { BWOS_CATALOG_NO_BUILD: "1" }, os, "server/start.ts");
  servers.push(srv);
  assert.equal(readFileSync(join(os, "addons", "hello", "server.ts"), "utf8"), "export default { id: 'hello' };\n", "hello's folder is back");
  assert.ok(readFileSync(join(os, "addons", "server.ts"), "utf8").includes("./hello/server.ts"));
  assert.equal(readTxn(data)!.state, "rolled_back");
  assert.equal(readLast(data)!.message, "Removing Hello Starter was stopped part-way, so everything was put back the way it was.");
  assert.deepEqual(leftovers(os), [], "nothing left beside it, the lock let go");
  assert.equal((await client(box).get("/os/api/health")).status, 200, "and the OS is running");
});

test("an add-on folder that's a link stops an add-on change in plain words instead of being quietly dropped", async () => {
  const fx = catalogFixture();
  const repo = fakeRepo();
  const elsewhere = mkdtempSync(join(tmpdir(), "bwos-catalog-linked-"));
  cleanups.push(() => rmSync(elsewhere, { recursive: true, force: true }));
  writeFileSync(join(elsewhere, "addon.ts"), "export default { id: 'mine' };\n");
  symlinkSync(elsewhere, join(repo, "addons", "mine"), "dir");
  const { api } = await osWithAddons(repo, await catalogServer(fx.files));
  const before = tree(repo);
  const r = await api.post("/os/api/catalog/addons/install", { id: "hello", confirmedCodeExecution: true, commit: COMMIT, sha256: fx.digests.hello });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, "Hello Starter wasn't installed. Your OS has an add-on folder that's a link to somewhere else (mine), so add-on changes can't be checked safely. Nothing was changed. Ask your agent to make it a plain folder.");
  assertPlain(r.data.error);
  assert.ok(!r.data.error.includes(elsewhere));
  assert.deepEqual(tree(repo), before);
});
