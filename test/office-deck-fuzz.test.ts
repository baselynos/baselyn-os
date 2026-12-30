// Random edit sequences over the PowerPoint editor's own edits, from every deck fixture, plain and with the awkward
// things added, asserting what must hold after every step: the engine and what it asserts are in office-deck-fuzz.ts.
// Seeded, so a failure replays exactly:
//   DECK_FUZZ_SEED=<seed>  that one sequence, every step printed
//   DECK_FUZZ=<n>          n sequences (the suite runs DEFAULT_RUNS; set more for a long run)
//   DECK_FUZZ_OUT=<dir>    each sequence's last deck written there (for office-check)
// The sequences run on a few worker threads at once (each takes every n-th seed), so the suite stays quick.
import { test } from "node:test";
import assert from "node:assert/strict";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { report, sequence, type Report } from "./office-deck-fuzz.ts";

const DEFAULT_RUNS = 2500;

test(`random edit sequences: every step keeps the deck whole, the save check passing and undo exact (${process.env.DECK_FUZZ_SEED ? `seed ${process.env.DECK_FUZZ_SEED}` : `${process.env.DECK_FUZZ ?? DEFAULT_RUNS} sequences`})`, async () => {
  const one = process.env.DECK_FUZZ_SEED, out = process.env.DECK_FUZZ_OUT, rep = report();
  if (one) sequence(Number(one), rep, true, out);
  else {
    const n = Number(process.env.DECK_FUZZ ?? DEFAULT_RUNS), k = Math.max(1, Math.min(8, availableParallelism() - 2, n));
    const parts = await Promise.all(Array.from({ length: k }, (_, w) => new Promise<{ rep?: Report; error?: string }>((res, rej) => {
      const seeds = Array.from({ length: n }, (_, i) => i + 1).filter((s) => s % k === w);
      const worker = new Worker(new URL("./office-deck-fuzz.ts", import.meta.url), { workerData: { deckFuzz: true, seeds, out } });
      worker.once("message", (m) => { res(m); void worker.terminate(); });
      worker.once("error", rej);
    })));
    const failed = parts.find((x) => x.error);
    if (failed) assert.fail(failed.error);
    for (const x of parts) {
      const r = x.rep!;
      rep.sequences += r.sequences; rep.steps += r.steps; rep.staleMenus += r.staleMenus; rep.unlinked += r.unlinked; rep.looked += r.looked; rep.typed += r.typed; rep.typingEnded += r.typingEnded; rep.twinSteps += r.twinSteps; rep.animCopies += r.animCopies; rep.idsKept += r.idsKept; rep.soundCopies += r.soundCopies; rep.helperAgain += r.helperAgain; rep.typedAfter += r.typedAfter;
      for (const [a, b] of r.ran) rep.ran.set(a, (rep.ran.get(a) ?? 0) + b);
      for (const [a, b] of r.refused) rep.refused.set(a, (rep.refused.get(a) ?? 0) + b);
    }
  }
  if (process.env.DECK_FUZZ || one) console.log(`${rep.sequences} sequences, ${rep.steps} steps; menus picked after the deck changed under them: ${rep.staleMenus}; shapes pasted or duplicated that look as they did: ${rep.looked} (placeholders pasted as shapes of their own: ${rep.unlinked}); typed in a table cell: ${rep.typed}, typing ended by a change: ${rep.typingEnded}; animations copied with shapes: ${rep.animCopies} (effects' sounds with them: ${rep.soundCopies}); shapes added where a name of a gone shape was above every id: ${rep.idsKept}; steps the same on a deck written with other prefixes: ${rep.twinSteps}; helper changes put in while typing worked out again first: ${rep.helperAgain}, typed in after: ${rep.typedAfter}; ran: ${[...rep.ran].map(([k, v]) => `${k} ${v}`).join(", ")}; refused: ${[...rep.refused].map(([k, v]) => `${k} (${v})`).join("; ") || "none"}`);
  if (!one) assert.ok(rep.steps > rep.sequences * 3, "the sequences did something"); // (one replayed may be short)
});
