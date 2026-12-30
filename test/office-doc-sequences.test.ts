// Seeded random edit sequences through the editor itself (office-doc-sequences.ts): every Word-made fixture and every
// case of the revision matrices, opened as the editor opens them, then 5 to 30 random operations made the way the
// editor makes them (typing, deleting across paragraph, list, table and cell edges, splitting and joining, formatting,
// headings, lists, tables and their rows, columns and merges, comments, notes, sections and page setup, bookmarks,
// cross-references, a table of contents, text boxes, find and replace, paste, Track changes on and off, single and
// all decisions, dictation, the helper, Undo and Redo). After each operation the document is held to what must always
// be true (runSequence says what). The sequences run on worker threads, a share each.
//
//   BWOS_DOC_SEQUENCES=<n>        how many (default 2000)
//   BWOS_DOC_SEQUENCES_FROM=<s>   the first seed (default 1000; seeds run s, s+1, …)
//   BWOS_DOC_SEQUENCES_FULL=1     every check after every operation (default: the reopen and the accepted-text
//                                 cross-check after every fifth and the last; the rest after every one)
import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { availableParallelism } from "node:os";

const N = Number(process.env.BWOS_DOC_SEQUENCES ?? 2000), FROM = Number(process.env.BWOS_DOC_SEQUENCES_FROM ?? 1000);
const FULL = process.env.BWOS_DOC_SEQUENCES_FULL === "1";
type Result = { name: string; seed: number; ops: string[]; failures: { step: number; op: string; what: string }[]; refused: number };

test(`${N} seeded random edit sequences: every save passes its guards, opens as it was, decides alike both ways, loses nothing, and Reject all gives back what Track changes found`, async () => {
  const threads = Math.max(1, Math.min(availableParallelism() - 2, 10, N));
  const shares: number[][] = Array.from({ length: threads }, () => []);
  for (let i = 0; i < N; i++) shares[i % threads].push(FROM + i);
  const results = (await Promise.all(shares.map((seeds) => new Promise<Result[]>((done, fail) => {
    const w = new Worker(new URL("./office-doc-sequences-worker.ts", import.meta.url), { workerData: { seeds, every: FULL } });
    w.once("message", done);
    w.once("error", fail);
  })))).flat();
  const steps = results.reduce((n, r) => n + r.ops.length, 0), stopped = results.reduce((n, r) => n + r.refused, 0);
  const failed = results.filter((r) => r.failures.length);
  console.log(`sequences ${results.length}, operations ${steps}, stopped or refused ${stopped}, failed ${failed.length}`);
  assert.equal(results.length, N);
  assert.deepEqual(failed.slice(0, 5).map((r) => `${r.name} seed ${r.seed} step ${r.failures[0].step} (${r.ops.slice(0, r.failures[0].step + 1).join(" | ")}): ${r.failures[0].what}`), []);
});
