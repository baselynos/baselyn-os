// Every test file has a data folder of its own. A test that loads the OS's modules straight into its own process, without
// saying where their data goes, used to open the databases in this checkout's data/: so did every other such test running
// at that moment, and one of them was turned away ("database is locked", three times in two full checks on 2026-12-26).
// Loaded before a test's first line (`node --import ./test/own-data.ts --test …`: deploy/gate.sh, package.json,
// scripts/check-suite.sh), and first of all by test/helpers.ts for a test run by itself. A test that names a folder keeps it.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// (the runner itself runs no test; a folder it took would reach every test it starts, as one they share)
const runner = process.execArgv.includes("--test") && !process.env.NODE_TEST_CONTEXT;
if (!runner && !process.env.BWOS_DATA) {
  const dir = mkdtempSync(join(tmpdir(), "bwos-own-data-"));
  process.env.BWOS_DATA = dir;
  process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* the machine's own clean-up takes it */ } });
}
