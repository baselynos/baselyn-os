// Preloaded into an OS under test (NODE_OPTIONS=--import), before the OS's own start: on SIGUSR2 it writes which of the
// names in FAKE_ENV_PROBE_NAMES are still in the server's process.env at that moment, to the file FAKE_ENV_PROBE. Used by
// test/secret-places-start.test.ts to see the real start-up seal the OS places' keys. Names only, never a value.
import { writeFileSync } from "node:fs";

const file = process.env.FAKE_ENV_PROBE;
const names = String(process.env.FAKE_ENV_PROBE_NAMES ?? "").split(",").filter(Boolean);
if (file) process.on("SIGUSR2", () => writeFileSync(file, JSON.stringify({ present: names.filter((n) => n in process.env) })));
