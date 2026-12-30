// Print the phone page an area would send, against that area's made-up data, without a phone:
//   node scripts/phone-page.ts <area> [path] [--q "words"] [--cursor <next>] [--act <id> [--row <id>] [--text "words"]]
//   node scripts/phone-page.ts areas [--demo <area>]      what `os.areas` sends (with that area's made-up data)
// It starts a throwaway OS (test/phone-pages/demo.ts) with the data in test/phone-pages/<area>.ts and stops it after.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { phone, type Demo } from "../test/phone-pages/demo.ts";

const [area, ...rest] = process.argv.slice(2);
if (!area) { console.error('Say which area: node scripts/phone-page.ts schedules   (or "areas" for the list)'); process.exit(2); }
const option = (name: string) => { const at = rest.indexOf("--" + name); return at < 0 ? undefined : rest.splice(at, 2)[1]; };
const q = option("q"), cursor = option("cursor"), act = option("act"), row = option("row"), text = option("text"), from = option("demo");
const path = rest[0];

const file = join(import.meta.dirname, "..", "test", "phone-pages", `${from ?? area}.ts`);
const demo: Demo = existsSync(file) ? (await import(file)).demo : {};
if (!existsSync(file) && area !== "areas") console.error(`(no made-up data yet: test/phone-pages/${area}.ts is missing, so this is an empty OS)`);

const test = await phone(demo);
try {
  const out = area === "areas" ? await test.areas()
    : await test.page(area, { ...(path ? { path } : {}), ...(q ? { q } : {}), ...(cursor ? { cursor } : {}), ...(act ? { act: { id: act, ...(row ? { row } : {}), ...(text ? { text } : {}) } } : {}) });
  console.log(JSON.stringify(out, null, 2));
} catch (error) {
  console.error("The OS refused: " + (error as Error).message);
  process.exitCode = 1;
} finally { await test.stop(); }
