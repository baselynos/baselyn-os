// Every test file has a data folder of its own. A test that loads the OS's modules straight into its own process, without
// saying where their data goes, used to open the databases in this checkout's data/: so did every other such test running
// at that moment, and one of them was turned away ("database is locked", three times in two full checks on 2026-12-26).
// Loaded before a test's first line (`node --import ./test/own-data.ts --test …`: deploy/gate.sh, package.json,
// scripts/check-suite.sh), and first of all by test/helpers.ts for a test run by itself. A test that names a folder keeps it.
// Inside deploy/gate.sh, this also:
//   1. Routes plain `import("vite")` UI builds to the gate's single fresh bundle (BWOS_GATE_DIST) via test/vite-reuse.ts.
//   2. Arms an unref'd per-file hard-exit backstop (BWOS_GATE_FILE_TIMEOUT_MS) so a wedged test process never holds a
//      worker slot until the whole-suite watchdog kills the entire run.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// (the runner itself runs no test; a folder or hook it took would reach every test or leak into the runner)
const runner = process.execArgv.includes("--test") && !process.env.NODE_TEST_CONTEXT;
if (!runner) {
  if (!process.env.BWOS_DATA) {
    const dir = mkdtempSync(join(tmpdir(), "bwos-own-data-"));
    process.env.BWOS_DATA = dir;
    // A checkout of the public repository has no bwos.config.json (every OS keeps its own, outside the code), and the OS's
    // modules read one as they load: there, a test that loads them straight in gets the smallest one that works.
    if (!process.env.BWOS_CONFIG && !existsSync(resolve(import.meta.dirname, "..", "bwos.config.json"))) {
      process.env.BWOS_CONFIG = join(dir, "config.json");
      writeFileSync(process.env.BWOS_CONFIG, JSON.stringify({ host: "127.0.0.1", port: 4100, library: { root: join(dir, "library") } }));
    }
    process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* the machine's own clean-up takes it */ } });
  }

  const gateDist = process.env.BWOS_GATE_DIST;
  if (gateDist && existsSync(join(gateDist, "index.html")) && typeof registerHooks === "function") {
    const reusePath = join(import.meta.dirname, "vite-reuse.ts");
    if (existsSync(reusePath)) {
      const reuseUrl = pathToFileURL(reusePath).href;
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === "vite" && context.parentURL !== reuseUrl) {
            return { url: reuseUrl, shortCircuit: true };
          }
          return nextResolve(specifier, context);
        },
      });
    }
  }

  const fileTimeoutMs = Number(process.env.BWOS_GATE_FILE_TIMEOUT_MS || 0);
  if (Number.isFinite(fileTimeoutMs) && fileTimeoutMs > 0) {
    const who = process.argv[1] ?? "unknown test file";
    const timer = setTimeout(() => {
      process.stderr.write(`\n== gate: test file timed out after ${Math.round(fileTimeoutMs / 1000)}s: ${who}\n`);
      process.exit(124);
    }, fileTimeoutMs);
    timer.unref();
  }
}
