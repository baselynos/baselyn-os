// A test reporter for deploy/gate.sh:
//   - Writes `<file>\t<test>` for every failed test, and `finished` once every file has run (read by BWOS_GATE_AGAIN).
//   - When BWOS_GATE_LIVE_FAIL=1, prints each failure to stderr the instant it happens so runs stopped early still name it.
//   - When BWOS_GATE_PASSED_FILE is set, commits a file ONLY once BOTH the worker's test:summary passed AND the parent
//     runner's file-level test:complete confirmed a clean exit (no error), regardless of stream arrival order. A file
//     whose assertions pass and then exits nonzero is never checkpointed as passed.
import { appendFileSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";

function relFile(file) {
  if (!file) return "?";
  const cwd = (() => { try { return realpathSync(process.cwd()); } catch { return resolve(process.cwd()); } })();
  const abs = (() => { try { return realpathSync(file); } catch { return resolve(file); } })();
  return relative(cwd, abs).replaceAll("\\", "/");
}

export default async function* failedTests(events) {
  const passedOut = process.env.BWOS_GATE_PASSED_FILE || "";
  const liveFail = process.env.BWOS_GATE_LIVE_FAIL === "1";
  const failedFiles = new Set();
  const summaryPassed = new Set();
  const parentExitedClean = new Set();
  const recordedPassed = new Set();
  const line = (s) => String(s).replace(/\s+/g, " ").trim();
  const maybeCommit = (file) => {
    if (!passedOut || !file || file === "?" || file.startsWith("..")) return;
    if (failedFiles.has(file) || recordedPassed.has(file)) return;
    if (!summaryPassed.has(file) || !parentExitedClean.has(file)) return;
    recordedPassed.add(file);
    try { appendFileSync(passedOut, `${file}\n`); } catch { /* best effort checkpoint */ }
  };

  for await (const { type, data } of events) {
    if (type === "test:fail" && data.todo === undefined && data.skip === undefined) {
      const file = relFile(data.entryFile || data.file);
      summaryPassed.delete(file);
      parentExitedClean.delete(file);
      failedFiles.add(file);
      const inside = data.details?.error?.failureType === "subtestsFailed";
      const name = inside ? "" : line(data.name);
      if (liveFail && !inside) {
        process.stderr.write(`\n!! fail: ${file}${name ? ` — ${name}` : ""}\n`);
      }
      yield `${file}\t${name}\n`;
    } else if (type === "test:summary" && (data?.entryFile || data?.file)) {
      const file = relFile(data.entryFile || data.file);
      const counts = data.counts ?? {};
      const ok = data.success === true && (counts.failed ?? 0) === 0 && (counts.cancelled ?? 0) === 0 && !failedFiles.has(file);
      if (ok) {
        summaryPassed.add(file);
        maybeCommit(file);
      } else {
        summaryPassed.delete(file);
        parentExitedClean.delete(file);
        failedFiles.add(file);
      }
    } else if (
      type === "test:complete" &&
      data?.entryFile === undefined &&
      data?.nesting === 0 &&
      typeof data?.file === "string" &&
      typeof data?.name === "string" &&
      data.line === 1 &&
      data.column === 1 &&
      relFile(data.name) === relFile(data.file)
    ) {
      // Parent-side FileTest completion fires only after the worker process has exited. Worker-forwarded events always
      // carry data.entryFile (and never sit at line 1 col 1), so a test named after its own file cannot match here.
      const file = relFile(data.file);
      if (data.details?.error || data.details?.passed === false) {
        summaryPassed.delete(file);
        parentExitedClean.delete(file);
        failedFiles.add(file);
      } else {
        parentExitedClean.add(file);
        maybeCommit(file);
      }
    }
  }
  yield "finished\n";
}
