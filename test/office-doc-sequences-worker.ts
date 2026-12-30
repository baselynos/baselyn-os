// One share of the random edit sequences (office-doc-sequences.test.ts hands each worker thread its seeds): the corpus
// of Word files, each sequence run and held to what must always be true (office-doc-sequences.ts runSequence), and
// what came of them sent back. Not a test file itself (no .test.ts): only ever run as a worker.
import { parentPort, workerData } from "node:worker_threads";
import { corpus, lengthOf, runSequence } from "./office-doc-sequences.ts";

const { seeds, every } = workerData as { seeds: number[]; every: boolean };
const files = corpus();
const out: { name: string; seed: number; ops: string[]; failures: { step: number; op: string; what: string }[]; refused: number }[] = [];
for (const seed of seeds) {
  const [name, bytes] = files[seed % files.length];
  const r = runSequence(bytes, seed, lengthOf(seed), every);
  out.push({ name, seed, ...r });
}
parentPort!.postMessage(out);
