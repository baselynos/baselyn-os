// The agents mirror (server/agent-files.ts): what counts as a planned deletion in rsync's dry-run output. The limit
// itself is checked on the VM, where GNU rsync runs: a pass that would delete more than DELETE_LIMIT files copies only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const box = mkdtempSync(join(tmpdir(), "bwos-agent-files-"));
writeFileSync(join(box, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4199, library: { root: box } }));
process.env.BWOS_CONFIG = join(box, "config.json");
process.env.BWOS_DATA = join(box, "data");
const { plannedDeletes, DELETE_LIMIT } = await import("../server/agent-files.ts");

test("a dry run's *deleting lines are the planned deletions; nothing else is", () => {
  const out = [
    "*deleting   factory/review-loop/SKILL.md",
    "*deleting   factory/review-loop/",
    ">f+++++++++ new-skill/SKILL.md",
    ".d..t...... factory/",
    "cd+++++++++ fresh/",
    "",
    "*deleting   folder with spaces/._notes.md",
  ].join("\n");
  assert.deepEqual(plannedDeletes(out), ["factory/review-loop/SKILL.md", "factory/review-loop/", "folder with spaces/._notes.md"]);
  assert.deepEqual(plannedDeletes(""), []);
  assert.ok(DELETE_LIMIT > 0 && DELETE_LIMIT < 50, "fewer than rsync's own --max-delete backstop");
});
