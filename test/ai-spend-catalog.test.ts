// AI spend keeps and shows only where its price list is (scheme, host, port): never the configured address's path,
// query or login, which could carry a token (server/ai-spend.ts catalogOrigin; scripts/ai-spend.py writes the origin too).
// Both ways a report arrives: one saved in data/ai-spend.json before this, read back at startup, and a fresh one from a
// stand-in collector. Fake values only.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { sandbox, useSandbox } from "./helpers.ts";

const TOKENED = "https://user:fake-catalog-pass@prices.example:8443/api/v1/models?api_key=fake-catalog-token-" + "t".repeat(16) + "#frag";
const ORIGIN = "https://prices.example:8443";

test("a report cached from before shows only the price list's origin, and so does a fresh one, as kept on disk", async () => {
  const box = await sandbox();
  useSandbox(box);
  const data = join(box.dir, "data"), file = join(data, "ai-spend.json");
  mkdirSync(data, { recursive: true });
  const report = { available: true, generatedAt: new Date().toISOString(), catalog: { ok: true, error: null, source: TOKENED } };
  writeFileSync(file, JSON.stringify(report));
  // Mira's usage scripts "on this machine" (test stand-ins), so AI spend has something to count
  process.env.BWOS_HERMES_SCRIPTS = resolve(import.meta.dirname, "fixtures", "hermes-usage");
  const spend = await import("../server/ai-spend.ts");
  assert.equal((await spend.get())?.catalog.source, ORIGIN, "the cached report, as /os/api/usage returns it");

  // a fresh run: a stand-in collector that prints a report with the full address in it
  const py = join(box.dir, "fake-python");
  writeFileSync(py, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify({ ...report, generatedAt: new Date().toISOString() })}\nJSON\n`, { mode: 0o755 });
  process.env.BWOS_SPEND_PY = py;
  assert.equal((await spend.refresh())?.catalog.source, ORIGIN, "the fresh report");
  const saved = readFileSync(file, "utf8");
  assert.equal(JSON.parse(saved).catalog.source, ORIGIN, "and as saved");
  assert.doesNotMatch(saved, /fake-catalog|api\/v1|user:/);
  assert.equal(spend.catalogOrigin({ available: true, catalog: { source: "not a url" } })?.catalog.source, "", "an address that doesn't parse shows nothing");
});
