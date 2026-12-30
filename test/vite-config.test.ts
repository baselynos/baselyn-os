// Regression test: os-core releases strip bwos.config.json (deploy/vm/publish-core-release.sh),
// so vite.config.ts must still load cleanly without it.
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");

test("vite.config.ts loads cleanly when bwos.config.json is absent (os-core mirror)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-vite-cfg-"));
  try {
    const copy = join(dir, "vite.config.ts");
    cpSync(join(ROOT, "vite.config.ts"), copy);
    // Point Vite plugin imports? Instead dynamically evaluate the file from a temp copy that has no sibling bwos.config.json,
    // by symlinking node_modules so @vitejs/plugin-react and vite resolve cleanly.
    const { symlinkSync } = await import("node:fs");
    symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
    symlinkSync(join(ROOT, "scripts"), join(dir, "scripts")); // (how the build cuts the program up: scripts/build-pieces.ts, which the release carries)
    const mod = await import(`${pathToFileURL(copy).href}?t=${Date.now()}`);
    const cfg = mod.default;
    assert.equal(typeof cfg, "object");
    assert.equal(cfg.server.proxy["/os"].target, "http://127.0.0.1:4100");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
