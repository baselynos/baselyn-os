// Config paths: "~/x" is under the home folder, anything else is relative to the core. A bare "~" (the Home workspace
// in the template and Kira's config) used to fall through to the core-relative branch and open <core>/~.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "bwos-config-expand-"));
const workspaces = [
  { name: "Home", path: "~" },
  { name: "Home slash", path: "~/" },
  { name: "Projects", path: "~/Projects" },
  { name: "Core data", path: "data" },
  { name: "Tmp", path: "/tmp" },
];
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4198, workspaces, library: { root: join(dir, "lib") } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const { ROOT, config, expand } = await import("../server/config.ts");

test('a bare "~" is the home folder, not a folder named ~ in the core', () => {
  assert.equal(expand("~"), homedir());
  assert.notEqual(expand("~"), resolve(ROOT, "~"));
});

test('"~/" and "~/x" are under the home folder; other paths keep their meaning', () => {
  assert.equal(expand("~/"), homedir());
  assert.equal(expand("~/Projects"), join(homedir(), "Projects"));
  assert.equal(expand("data"), join(ROOT, "data"));
  assert.equal(expand("/tmp"), "/tmp");
  // only "~" alone or "~/…" means home: "~user" and "~foo" stay core-relative names, as before
  assert.equal(expand("~foo"), resolve(ROOT, "~foo"));
});

test("the Home workspace opens the home folder whether the config says ~ or ~/", () => {
  assert.deepEqual(config.workspaces, [
    { name: "Home", path: homedir() },
    { name: "Home slash", path: homedir() },
    { name: "Projects", path: join(homedir(), "Projects") },
    { name: "Core data", path: join(ROOT, "data") },
    { name: "Tmp", path: "/tmp" },
  ]);
});
