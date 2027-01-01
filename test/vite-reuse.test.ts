// Tests for test/vite-reuse.ts and the test/own-data.ts hooks (single Vite build reuse + per-file timeout backstop).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canReuseGateDist } from "./vite-reuse.ts";

const REPO = resolve(import.meta.dirname, "..");

test("canReuseGateDist accepts plain repo builds and rejects custom aliases, plugins, or other roots", () => {
  const gate = mkdtempSync(join(tmpdir(), "bwos-vgate-"));
  const out = mkdtempSync(join(tmpdir(), "bwos-vout-"));
  try {
    writeFileSync(join(gate, "index.html"), "<html>ok</html>");
    const ok = canReuseGateDist(
      { root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: out, emptyOutDir: true, copyPublicDir: false } },
      REPO, gate,
    );
    assert.ok(ok, "plain standard build is reusable");
    assert.equal(ok.copyPublicDir, false);
    assert.equal(ok.emptyOutDir, true);

    const withPub = canReuseGateDist({ root: REPO, logLevel: "error", build: { outDir: out } }, REPO, gate);
    assert.ok(withPub && withPub.copyPublicDir === true, "omitted copyPublicDir defaults to true");
    assert.equal(withPub.emptyOutDir, false, "external outDir defaults emptyOutDir to false, matching Vite");

    const insideOut = join(REPO, ".tmp-vite-reuse-check");
    const insideReuse = canReuseGateDist({ root: REPO, logLevel: "error", build: { outDir: insideOut } }, REPO, gate);
    assert.ok(insideReuse && insideReuse.emptyOutDir === true, "in-root outDir defaults emptyOutDir to true, matching Vite");

    // Child directory whose name merely starts with `..` (like `..cache`) is still strictly inside root
    const dotDotChild = canReuseGateDist({ root: REPO, logLevel: "error", build: { outDir: join(REPO, "..cache") } }, REPO, gate);
    assert.ok(dotDotChild && dotDotChild.emptyOutDir === true, "..cache inside root is strictly inside root");

    // outDir equal to or containing repo root must be rejected (never overwrite or recursively delete the checkout)
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: "." } }, REPO, gate),
      null,
      "outDir '.' equals repo root and must never reuse/wipe checkout",
    );
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: ".." } }, REPO, gate),
      null,
      "outDir '..' contains repo root and must never reuse/wipe parent",
    );

    assert.equal(
      canReuseGateDist({ root: REPO, resolve: { alias: { "@twilio/voice-sdk": "/fake.ts" } }, build: { outDir: out } }, REPO, gate),
      null,
      "custom resolve.alias must invoke real Vite",
    );
    assert.equal(
      canReuseGateDist({ root: REPO, plugins: [], build: { outDir: out } }, REPO, gate),
      null,
      "custom plugins must invoke real Vite",
    );
    assert.equal(
      canReuseGateDist({ root: out, build: { outDir: out } }, REPO, gate),
      null,
      "different root must invoke real Vite",
    );
    // Omitting `root` after chdir to another directory must NOT reuse this repo's bundle
    const prevCwd = process.cwd();
    try {
      process.chdir(out);
      assert.equal(
        canReuseGateDist({ build: { outDir: out } }, REPO, gate),
        null,
        "omitted root from another cwd must NOT reuse repo dist",
      );
    } finally {
      process.chdir(prevCwd);
    }
    // Overlapping outDir (same, parent, or child of gateDist) must be rejected
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: gate } }, REPO, gate),
      null,
      "outDir pointing at gateDist itself must not wipe gateDist",
    );
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: join(gate, "nested") } }, REPO, gate),
      null,
      "outDir inside gateDist must be rejected",
    );
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: resolve(gate, "..") } }, REPO, gate),
      null,
      "outDir containing gateDist must be rejected",
    );
    assert.equal(
      canReuseGateDist({ root: REPO, build: { outDir: out } }, REPO, join(gate, "missing")),
      null,
      "missing index.html disables reuse",
    );
  } finally {
    rmSync(gate, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  }
});

test("build() preserves pre-existing files in external outDir when emptyOutDir is omitted and refuses overlapping gateDist", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-vguard-"));
  try {
    const gate = join(dir, "gate-dist"), out = join(dir, "out-dist");
    mkdirSync(gate, { recursive: true });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(gate, "index.html"), "<!doctype html><title>gate</title>");
    writeFileSync(join(out, "keep-me.txt"), "still-here");

    const script = join(dir, "guard.test.ts");
    writeFileSync(script, `
      import { test } from "node:test";
      import assert from "node:assert/strict";
      import { existsSync } from "node:fs";
      import { join } from "node:path";
      test("external outDir preserves existing files and overlapping gateDist throws", async () => {
        const vite = await import("vite");
        await vite.build({
          root: ${JSON.stringify(REPO)},
          logLevel: "error",
          build: { outDir: ${JSON.stringify(out)}, copyPublicDir: false },
        });
        assert.ok(existsSync(${JSON.stringify(join(out, "keep-me.txt"))}), "external outDir preserved existing file");
        assert.ok(existsSync(${JSON.stringify(join(out, "index.html"))}), "copied index.html");
        await assert.rejects(
          () => vite.build({ root: ${JSON.stringify(REPO)}, build: { outDir: ${JSON.stringify(join(gate, "sub"))} } }),
          /overlapping shared BWOS_GATE_DIST/,
        );
      });
    `);
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BWOS_|NODE_TEST_|NODE_OPTIONS)/.test(k)));
    const r = spawnSync("node", ["--import", "./test/own-data.ts", "--test", script], {
      cwd: REPO,
      env: { ...cleanEnv, BWOS_GATE_DIST: gate },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("own-data.ts routes plain import('vite').build() to BWOS_GATE_DIST in milliseconds and leaves createServer intact", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-vhook-"));
  try {
    const gate = join(dir, "gate-dist"), out = join(dir, "out-dist");
    mkdirSync(join(gate, "assets"), { recursive: true });
    writeFileSync(join(gate, "index.html"), "<!doctype html><title>from-gate</title>");
    writeFileSync(join(gate, "assets", "app.js"), "console.log('reused');");

    const script = join(dir, "probe.test.ts");
    writeFileSync(script, `
      import { test } from "node:test";
      import assert from "node:assert/strict";
      import { existsSync, readFileSync, rmSync } from "node:fs";
      import { join } from "node:path";
      test("reuses gate dist cleanly", async () => {
        const vite = await import("vite");
        assert.equal(typeof vite.createServer, "function", "other Vite exports remain available");
        const t0 = Date.now();
        await vite.build({
          root: ${JSON.stringify(REPO)},
          configFile: ${JSON.stringify(join(REPO, "vite.config.ts"))},
          logLevel: "error",
          build: { outDir: ${JSON.stringify(out)}, emptyOutDir: true, copyPublicDir: false },
        });
        const elapsed = Date.now() - t0;
        assert.ok(elapsed < 3000, "copy reuse must be fast, took " + elapsed + "ms");
        assert.equal(readFileSync(${JSON.stringify(join(out, "index.html"))}, "utf8"), "<!doctype html><title>from-gate</title>");
        // Mutating outDir must NOT touch the shared gateDist
        rmSync(${JSON.stringify(join(out, "index.html"))});
        assert.ok(existsSync(${JSON.stringify(join(gate, "index.html"))}));
      });
    `);
    const r = spawnSync("node", ["--import", "./test/own-data.ts", "--test", script], {
      cwd: REPO,
      env: { ...process.env, BWOS_GATE_DIST: gate, NODE_TEST_CONTEXT: undefined },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("own-data.ts hard-exit watchdog terminates a wedged test process with a leaked interval", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-vtimeout-"));
  try {
    const script = join(dir, "wedged.test.ts");
    writeFileSync(script, `
      import { test } from "node:test";
      test("leaks a ref interval forever", () => new Promise(() => { setInterval(() => {}, 250); }));
    `);
    const t0 = Date.now();
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BWOS_|NODE_TEST_|NODE_OPTIONS)/.test(k)));
    const r = spawnSync("node", ["--import", "./test/own-data.ts", "--test", script], {
      cwd: REPO,
      env: { ...cleanEnv, BWOS_GATE_FILE_TIMEOUT_MS: "1200" },
      encoding: "utf8",
      timeout: 15_000,
    });
    const elapsed = Date.now() - t0;
    assert.notEqual(r.status, 0, "wedged test must fail");
    assert.ok(elapsed < 10_000, `watchdog should kill well under 10s, took ${elapsed}ms`);
    assert.match(r.stderr + r.stdout, /test file timed out after 1s/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
