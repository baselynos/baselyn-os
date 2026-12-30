// Random edit sequences over the Spreadsheets editor's own edits, from every Excel-made workbook and the awkward ones,
// asserting what must hold after every step: the engine and what it asserts are in office-sheet-fuzz.ts. Seeded, so a
// failure replays exactly:
//   SHEET_FUZZ_SEED=<seed>  that one sequence, every step printed
//   SHEET_FUZZ=<n>          n sequences (the suite runs DEFAULT_RUNS; set more for a long run)
//   SHEET_FUZZ_OUT=<dir>    each sequence's last workbook written there (for office-check)
// The sequences run on a few worker threads at once (each takes every k-th seed), so the suite stays quick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { report, sequence, startFor, starts, type Report } from "./office-sheet-fuzz.ts";

const DEFAULT_RUNS = 3000;

test(`random edit sequences: every step saves through the checks, opens again as it was, loses nothing and undoes exactly (${process.env.SHEET_FUZZ_SEED ? `seed ${process.env.SHEET_FUZZ_SEED}` : `${process.env.SHEET_FUZZ ?? DEFAULT_RUNS} sequences`})`, { timeout: 1_800_000 }, async () => {
  const one = process.env.SHEET_FUZZ_SEED, out = process.env.SHEET_FUZZ_OUT, rep = report(), t0 = Date.now();
  if (one) await sequence(startFor(await starts(), Number(one)), Number(one), rep, true, out);
  else {
    const n = Number(process.env.SHEET_FUZZ ?? DEFAULT_RUNS), k = Math.max(1, Math.min(8, availableParallelism() - 2, n));
    const parts = await Promise.all(Array.from({ length: k }, (_, w) => new Promise<{ rep?: Report; error?: string }>((res, rej) => {
      const seeds = Array.from({ length: n }, (_, i) => i + 1).filter((s) => s % k === w);
      const worker = new Worker(new URL("./office-sheet-fuzz.ts", import.meta.url), { workerData: { sheetFuzz: true, seeds, out } });
      worker.once("message", (m) => { res(m); void worker.terminate(); });
      worker.once("error", rej);
    })));
    const failed = parts.filter((x) => x.error);
    if (failed.length) assert.fail(failed.map((x) => x.error).join("\n\n"));
    for (const x of parts) {
      const r = x.rep!;
      rep.sequences += r.sequences; rep.steps += r.steps;
      for (const [a, b] of r.ran) rep.ran.set(a, (rep.ran.get(a) ?? 0) + b);
      for (const [a, b] of r.refused) rep.refused.set(a, (rep.refused.get(a) ?? 0) + b);
    }
  }
  if (process.env.SHEET_FUZZ || one) console.log(`${rep.sequences} sequences, ${rep.steps} steps in ${((Date.now() - t0) / 1000).toFixed(1)} s; ran: ${[...rep.ran].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}; refused: ${[...rep.refused].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`).join("; ") || "none"}`);
  assert.ok(rep.steps > rep.sequences * 3, "the sequences did something");
});
