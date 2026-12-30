// How long does one phone request hold the OS? Starts a throwaway OS with made-up data at size (test/phone-pages/load.ts:
// a Library of 20,000 files, a Files workspace 6 deep with 20,000 entries, 300 skills, 2,000 content items, 5,000 jots),
// asks for `os.areas` and every area's first page, cold and warm, and prints the longest the OS's thread was held.
//   node scripts/phone-load.ts            the full size (seeding takes a minute)
//   node scripts/phone-load.ts --small    a tenth of it, to try the script
// The bar: no request holds the thread longer than 50 ms warm, or 250 ms cold.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phone } from "../test/phone-pages/demo.ts";
import { FULL, loadDemo, measureAll, type Sizes } from "../test/phone-pages/load.ts";

const small = process.argv.includes("--small");
const sizes: Sizes = small ? { library: 2000, files: 2000, skills: 30, content: 200, jots: 500, projects: 5 } : FULL;
const scratch = mkdtempSync(join(tmpdir(), "bwos-load-")), lagFile = join(scratch, "held.txt");
console.log(`Seeding a made-up OS: ${Object.entries(sizes).map(([what, n]) => `${n.toLocaleString("en-US")} ${what}`).join(", ")} ...`);
const test = await phone(loadDemo(sizes, lagFile));
try {
  console.log("Longest hold of the OS's thread per request (cold = the first ask after the OS starts; warm = asked again after every short cache ran out):");
  const rows = await measureAll(test, lagFile, (line) => console.log("  " + line), small ? 3000 : 65_000);
  const over = rows.filter((row) => row.cold.longest > 250 || row.warm.longest > 50 || row.cold.after > 250 || row.warm.after > 50);
  console.log(over.length ? `Over the bar (50 ms warm, 250 ms cold): ${over.map((row) => row.what).join(", ")}` : "Every request is inside the bar (50 ms warm, 250 ms cold).");
  process.exitCode = over.length ? 1 : 0;
} finally { await test.stop(); rmSync(scratch, { recursive: true, force: true }); }
