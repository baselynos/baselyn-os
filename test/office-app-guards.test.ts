// The scripts that drive Adobe Acrobat, Word, Excel and PowerPoint on the Mac (scripts/pdf-check.mjs,
// pdf-af-oracle.mjs, office-check.mjs, office-revisions-oracle.mjs, and the driver acrobat-driver.mjs) are commands a
// person runs, never modules: importing one must launch nothing (the owner's rule, 2026-10-12, after an import opened
// Acrobat). Each is imported here in a child process whose PATH holds only stand-ins for open, osascript, pgrep, lsof,
// unzip and swift (each records that it was called and does nothing else) and whose home is a fresh folder, so even a
// broken guard couldn't reach a real app: the commands refuse to load, the driver loads without doing anything, and
// every driver function refuses when called from anywhere but its own commands. Nothing may have called a stand-in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPTS = join(import.meta.dirname, "..", "scripts");
const COMMANDS = ["pdf-check.mjs", "pdf-af-oracle.mjs", "office-check.mjs", "office-revisions-oracle.mjs"];

test("importing a script that drives Acrobat or Office launches nothing: the commands refuse to load, the driver's functions refuse to act", () => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-app-guard-")), bin = join(dir, "bin"), home = join(dir, "home"), log = join(dir, "called.log");
  mkdirSync(bin); mkdirSync(home);
  try {
    for (const name of ["open", "osascript", "pgrep", "lsof", "unzip", "swift"]) {
      const p = join(bin, name);
      writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit 1\n`); chmodSync(p, 0o755);
    }
    const code = `
      const out = {};
      for (const f of ${JSON.stringify(COMMANDS)}) {
        try { await import(${JSON.stringify(pathToFileURL(SCRIPTS).href)} + "/" + f); out[f] = "loaded"; } catch (e) { out[f] = String(e?.message ?? e); }
      }
      const d = await import(${JSON.stringify(pathToFileURL(join(SCRIPTS, "acrobat-driver.mjs")).href)});
      out.driver = Object.keys(d).sort();
      for (const fn of ["osa", "running", "docs", "dialogs", "answer", "lock", "begin", "stillFree", "openCopy", "doScript", "modified", "closeCopy", "finish"]) {
        try { await d[fn]("x.pdf", []); out["call " + fn] = "acted"; } catch (e) { out["call " + fn] = String(e?.message ?? e); }
      }
      console.log(JSON.stringify(out));`;
    const raw = execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { PATH: bin, HOME: home, TMPDIR: dir }, cwd: dir, encoding: "utf8", timeout: 60_000 });
    const out = JSON.parse(raw.trim().split("\n").pop()!);
    for (const f of COMMANDS) assert.match(out[f], /is a command: run it with node, don't import it/, f);
    assert.ok(out.driver.includes("begin") && out.driver.includes("openCopy"), "the driver loads (its functions are there)");
    for (const [k, v] of Object.entries(out)) if (k.startsWith("call ")) assert.match(String(v), /acts only for its commands/, `${k} refused`);
    assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "", "no stand-in for open, osascript and the rest was called");
    assert.equal(existsSync(join(home, "Projects")), false, "nothing was staged");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
