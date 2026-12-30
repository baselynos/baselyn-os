// The add-on lists (addons/defs.ts, client.ts, ui.ts, server.ts; src/lib/addon.ts): every add-on folder is listed and
// every listed add-on has its folder, no add-on reuses a core id, and the core reaches an add-on only through the four
// lists, so a branch that carries add-ons adds files without editing main's (addons/README.md).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { placeAfter, type AddonClient, type AddonDef } from "../src/lib/addon.ts";
import { syncAddons } from "../scripts/sync-addons.mjs";
import { blocked, clearExtraBlockedPaths, registerBlockedPaths } from "../server/blocked.ts";
import { ADDON_DEFS } from "../addons/defs.ts";
import { ADDON_CLIENTS } from "../addons/client.ts";
import { SERVER_ADDONS } from "../addons/server.ts";
import { FEATURE_REGISTRY } from "../src/lib/instance-defs.ts";

const REPO = resolve(import.meta.dirname, "..");
const ADDONS = join(REPO, "addons");
const DEFS: readonly AddonDef[] = ADDON_DEFS;
const CLIENTS: readonly AddonClient[] = ADDON_CLIENTS;
const LISTS = ["defs.ts", "client.ts", "ui.ts", "server.ts"];
const folders = () => readdirSync(ADDONS).filter((f) => statSync(join(ADDONS, f)).isDirectory() && !f.startsWith("."));
// addons/ui.ts is React (Vite only): its ids are read from the file
const uiIds = () => [...readFileSync(join(ADDONS, "ui.ts"), "utf8").matchAll(/from "\.\/([\w-]+)\//g)].map((m) => m[1]);

test("every add-on folder is in the lists, and every add-on in the lists has its folder", () => {
  const listed = new Set([...DEFS.map((a) => a.id), ...CLIENTS.map((c) => c.id), ...SERVER_ADDONS.map((s) => s.id), ...uiIds()]);
  for (const f of folders()) assert.ok(listed.has(f), `addons/${f}/ is in none of the lists`);
  for (const id of listed) assert.ok(existsSync(join(ADDONS, id)), `"${id}" is listed but addons/${id}/ isn't there`);
  for (const l of LISTS) assert.ok(existsSync(join(ADDONS, l)), `addons/${l}`);
});

test("an add-on's ids never reuse the core's", () => {
  const coreFeatures = FEATURE_REGISTRY.map((f) => f.id as string).filter((id) => !DEFS.some((a) => a.features?.some((f) => f.id === id)));
  for (const a of DEFS) for (const f of a.features ?? []) assert.ok(!coreFeatures.includes(f.id), `${a.id}: switch "${f.id}" is a core switch`);
  const store = readFileSync(join(REPO, "src/lib/store.tsx"), "utf8");
  const coreViews = [...(store.match(/export type CoreViewId = ([^;]+);/)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
  assert.ok(coreViews.includes("command") && coreViews.includes("settings"), "read the core views from lib/store.tsx");
  for (const c of CLIENTS) for (const v of c.views ?? []) assert.ok(!coreViews.includes(v.id), `${c.id}: view "${v.id}" is a core view`);
  const ids = [...DEFS.map((a) => a.id), ...CLIENTS.map((c) => c.id)];
  assert.equal(new Set(DEFS.map((a) => a.id)).size, DEFS.length, "add-on ids are unique in addons/defs.ts");
  assert.ok(ids.every((id) => /^[a-z][a-z0-9-]*$/.test(id)), "add-on ids are folder names: lowercase, digits, dashes");
});

test("the core reaches an add-on only through the four lists, each from its own side", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? (f === "node_modules" ? [] : files(p)) : /\.(ts|tsx|mjs|js)$/.test(f) ? [p] : [];
  });
  const bad: string[] = [];
  for (const top of ["src", "server", "scripts"]) for (const f of files(join(REPO, top))) {
    const text = readFileSync(f, "utf8"), rel = relative(REPO, f);
    for (const m of text.matchAll(/(?:from|import\()\s*["']([^"']*addons\/[^"']*)["']/g)) {
      const target = relative(ADDONS, resolve(join(f, ".."), m[1])).replace(/\.tsx?$/, "");
      if (!LISTS.map((l) => l.replace(/\.ts$/, "")).includes(target)) bad.push(`${rel} imports addons/${target} (only the four lists)`);
      if (target === "ui" && !rel.startsWith("src/")) bad.push(`${rel} imports addons/ui.ts (screens are the UI's)`);
      if (target === "server" && !rel.startsWith("server/")) bad.push(`${rel} imports addons/server.ts (the server's only)`);
    }
  }
  assert.deepEqual(bad, []);
});

test("placing an add-on's entries after the core entry each names", () => {
  const core = ["a", "b", "c"].map((id) => ({ id }));
  const out = placeAfter(core, [{ id: "x", after: "a" }, { id: "y", after: "a" }, { id: "z" }, { id: "w", after: "nope" }, { id: "v", after: "c" }], (e) => e.id);
  assert.deepEqual(out.map((e) => e.id), ["a", "x", "y", "b", "c", "v", "z", "w"], "after its anchor in their own order; no anchor (or an unknown one): at the end");
  assert.deepEqual(core.map((e) => e.id), ["a", "b", "c"], "the core list itself is untouched");
});

test("syncAddons discovers addon.json manifests deterministically and preserves manual entries", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-sync-addons-"));
  try {
    const addonsDir = join(dir, "addons");
    mkdirSync(join(addonsDir, "legacy"), { recursive: true });
    mkdirSync(join(addonsDir, "sample"), { recursive: true });
    writeFileSync(join(addonsDir, "legacy", "addon.ts"), "export default { id: 'legacy' };\n");
    writeFileSync(join(addonsDir, "legacy", "client.ts"), "export default { id: 'legacy' };\n");
    writeFileSync(join(addonsDir, "legacy", "ui.tsx"), "export default { id: 'legacy' };\n");
    writeFileSync(join(addonsDir, "legacy", "server.ts"), "export default { id: 'legacy', mount() {} };\n");
    writeFileSync(join(addonsDir, "defs.ts"), `import type { AddonDef } from "../src/lib/addon.ts";\nimport legacy from "./legacy/addon.ts";\nexport const ADDON_DEFS: readonly AddonDef[] = [\n  legacy,\n];\n`);
    writeFileSync(join(addonsDir, "client.ts"), `import type { AddonClient } from "../src/lib/addon.ts";\nimport legacy from "./legacy/client.ts";\nexport const ADDON_CLIENTS: readonly AddonClient[] = [\n  legacy,\n];\n`);
    writeFileSync(join(addonsDir, "ui.ts"), `import type { AddonUi } from "../src/lib/addon-ui.ts";\nimport legacy from "./legacy/ui.tsx";\nexport const ADDON_UIS: readonly AddonUi[] = [\n  legacy,\n];\n`);
    writeFileSync(join(addonsDir, "server.ts"), `import type { ServerAddon } from "../server/addon-kit.ts";\nimport legacy from "./legacy/server.ts";\nexport const SERVER_ADDONS: readonly ServerAddon[] = [\n  legacy,\n];\n`);
    writeFileSync(join(addonsDir, "sample", "addon.json"), JSON.stringify({
      id: "sample",
      name: "Sample Add-on",
      version: "1.0.0",
      description: "Test manifest",
      entry: { defs: "addon.ts", client: "client.ts", ui: "ui.tsx", server: "server.ts" },
    }));
    writeFileSync(join(addonsDir, "sample", "addon.ts"), "export default { id: 'sample' };\n");
    writeFileSync(join(addonsDir, "sample", "client.ts"), "export default { id: 'sample' };\n");
    writeFileSync(join(addonsDir, "sample", "ui.tsx"), "export default { id: 'sample' };\n");
    writeFileSync(join(addonsDir, "sample", "server.ts"), "export default { id: 'sample', mount() {} };\n");

    const first = syncAddons(dir);
    assert.deepEqual(first.manifestIds, ["sample"]);
    assert.ok(first.changed.length === 4);
    for (const file of ["defs.ts", "client.ts", "ui.ts", "server.ts"]) {
      const text = readFileSync(join(addonsDir, file), "utf8");
      assert.ok(text.includes("./legacy/"), `${file} preserves manual entry`);
      assert.ok(text.includes("./sample/"), `${file} adds manifest entry`);
    }
    const second = syncAddons(dir, { check: true });
    assert.deepEqual(second.changed, [], "idempotent on second pass");

    rmSync(join(addonsDir, "sample"), { recursive: true, force: true });
    const afterRemove = syncAddons(dir);
    assert.deepEqual(afterRemove.manifestIds, []);
    assert.ok(!readFileSync(join(addonsDir, "defs.ts"), "utf8").includes("./sample/"));
    assert.ok(readFileSync(join(addonsDir, "defs.ts"), "utf8").includes("./legacy/"));

    mkdirSync(join(addonsDir, "bad"), { recursive: true });
    writeFileSync(join(addonsDir, "bad", "addon.json"), JSON.stringify({
      id: "bad",
      name: "Bad",
      version: "1.0.0",
      description: "Bad path test",
      entry: { defs: "../escape.ts" },
    }));
    assert.throws(() => syncAddons(dir), /invalid defs entry|escapes add-on folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("syncAddons keeps hand-wired entries however they're quoted, and refuses a line it can't keep or a linked list", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-sync-addons-"));
  try {
    const addonsDir = join(dir, "addons");
    mkdirSync(join(addonsDir, "mine"), { recursive: true });
    writeFileSync(join(addonsDir, "mine", "addon.ts"), "export default { id: 'mine' };\n");
    writeFileSync(join(addonsDir, "mine", "server.ts"), "export default { id: 'mine', mount() {} };\n");
    // hand-wired, single quotes, no semicolon, a trailing comment: all valid TypeScript an agent may write
    const defs = `import type { AddonDef } from '../src/lib/addon.ts';\nimport mine from './mine/addon.ts' // mine\nexport const ADDON_DEFS: readonly AddonDef[] = [\n  mine, // first\n];\n`;
    writeFileSync(join(addonsDir, "defs.ts"), defs);
    writeFileSync(join(addonsDir, "client.ts"), `import type { AddonClient } from "../src/lib/addon.ts";\nexport const ADDON_CLIENTS: readonly AddonClient[] = [\n];\n`);
    writeFileSync(join(addonsDir, "ui.ts"), `import type { AddonUi } from "../src/lib/addon-ui.ts";\nexport const ADDON_UIS: readonly AddonUi[] = [\n];\n`);
    writeFileSync(join(addonsDir, "server.ts"), `import type { ServerAddon } from "../server/addon-kit.ts";\nimport mine from './mine/server.ts';\nexport const SERVER_ADDONS: readonly ServerAddon[] = [\n  mine\n];\n`);
    mkdirSync(join(addonsDir, "sample"));
    writeFileSync(join(addonsDir, "sample", "addon.json"), JSON.stringify({ id: "sample", name: "Sample", version: "1.0.0", description: "x", entry: { defs: "addon.ts" } }));
    writeFileSync(join(addonsDir, "sample", "addon.ts"), "export default { id: 'sample' };\n");
    syncAddons(dir, { strict: true });
    const d = readFileSync(join(addonsDir, "defs.ts"), "utf8");
    assert.match(d, /import mine from "\.\/mine\/addon\.ts";/, "the single-quoted hand-wired import is kept");
    assert.match(d, /^\s+mine,$/m, "and so is its list entry");
    assert.ok(d.includes("./sample/addon.ts"));
    assert.match(readFileSync(join(addonsDir, "server.ts"), "utf8"), /import mine from "\.\/mine\/server\.ts";[\s\S]*\[\n\s+mine,/);
    assert.deepEqual(syncAddons(dir, { check: true }).changed, [], "and stays the same on the next pass");

    // a line it doesn't know how to keep: refused, naming why, and nothing is written
    for (const [what, text] of [
      ["an import of another kind", `import * as all from "./mine/addon.ts";\nexport const ADDON_DEFS = [\n];\n`],
      ["a spread in the list", `import mine from "./mine/addon.ts";\nexport const ADDON_DEFS = [\n  ...mine,\n];\n`],
      ["code outside the list", `import mine from "./mine/addon.ts";\nconst extra = 1;\nexport const ADDON_DEFS = [\n  mine,\n];\n`],
      ["an import not in the list", `import mine from "./mine/addon.ts";\nexport const ADDON_DEFS = [\n];\n`],
      ["a list that isn't closed", `import mine from "./mine/addon.ts";\nexport const ADDON_DEFS = [\n  mine,\n`],
      ["two entries on one line", `import mine from "./mine/addon.ts";\nimport sample from "./sample/addon.ts";\nexport const ADDON_DEFS = [\n  mine, sample,\n];\n`],
    ] as [string, string][]) {
      writeFileSync(join(addonsDir, "defs.ts"), text);
      assert.throws(() => syncAddons(dir, { strict: true }), (e: any) => e?.unsupported === "defs.ts", what);
      assert.throws(() => syncAddons(dir), (e: any) => e?.unsupported === "defs.ts", `${what} (not strict either)`);
      assert.equal(readFileSync(join(addonsDir, "defs.ts"), "utf8"), text, `${what}: left as it was`);
    }
    writeFileSync(join(addonsDir, "defs.ts"), defs);

    // a list that's a link to somewhere else: refused before anything is written, the link and its target untouched
    const elsewhere = mkdtempSync(join(tmpdir(), "bwos-sync-elsewhere-"));
    try {
      writeFileSync(join(elsewhere, "ui.ts"), "outside\n");
      rmSync(join(addonsDir, "ui.ts"));
      symlinkSync(join(elsewhere, "ui.ts"), join(addonsDir, "ui.ts"));
      const before = readFileSync(join(addonsDir, "defs.ts"), "utf8");
      assert.throws(() => syncAddons(dir), (e: any) => e?.linked === "ui.ts");
      assert.equal(readFileSync(join(elsewhere, "ui.ts"), "utf8"), "outside\n");
      assert.ok(lstatSync(join(addonsDir, "ui.ts")).isSymbolicLink());
      assert.equal(readFileSync(join(addonsDir, "defs.ts"), "utf8"), before, "no list was written");
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("registerBlockedPaths extends core blocked() checks for add-on private files", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-blocked-addon-"));
  const secretFile = join(dir, "private.json");
  writeFileSync(secretFile, "{}");
  try {
    assert.equal(blocked(secretFile, []), null);
    registerBlockedPaths([secretFile]);
    assert.ok(blocked(secretFile, []));
    assert.ok(blocked(join(dir, "private.json", "nested"), []));
  } finally {
    clearExtraBlockedPaths();
    rmSync(dir, { recursive: true, force: true });
  }
});
