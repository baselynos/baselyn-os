// Loaded only by the two synthetic timing OSes. Stamps the post-commit invalidation on the
// same machine clock as the sealed client. The log holds only an ordinal, a revision and a time.
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { messageChanges } from "../../server/message-changes.ts";

const data = process.env.BWOS_DATA;
if (process.env.NODE_ENV === "test" && data) {
  const seen = new Set<string>();
  if (process.env.BWOS_TEST_THROW_MESSAGE_CHANGE === "1") {
    messageChanges.prependListener("changed", () => { throw new Error("Fixture change listener failed."); });
  }
  // The local access test forces a pending invalidation after the feature switch changed.
  process.on("SIGUSR2", () => messageChanges.emit("changed", Number.MAX_SAFE_INTEGER, null));
  messageChanges.on("changed", (revision: number, link: string | null) => {
    if (!link) return;
    const at = process.hrtime.bigint().toString();
    try {
      const path = join(data, "messages", `thread-${link}.json`);
      const { items } = JSON.parse(readFileSync(path, "utf8"));
      const last = items.at(-1);
      const sample = /^Timing sample (\d+)$/.exec(last?.text ?? "");
      if (!sample || seen.has(last.id)) return;
      seen.add(last.id);
      appendFileSync(join(data, "messages-timing.ndjson"), JSON.stringify({ sample: Number(sample[1]), revision, at }) + "\n");
    } catch { /* A change can precede the first chat row. */ }
  });
}
