// Screenshots of a family copy's Family → Kitchen (Kira OS's kind) with made-up data, at phone and desktop width, for a
// hand-over. Starts a throwaway OS as a family copy that was sent the made-up kitchen (test/phone-pages/kitchen.ts
// copyDemo), with one change on its way and one the owner's OS didn't take, builds the UI into a scratch folder, and
// writes PNGs into the folder given (default: a new one in the system's temp folder).
//   node scripts/kitchen-copy-shots.ts [out folder]
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configure, sandbox, start, stop, TOKEN } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";
import { copyDemo, SYNC_KEY } from "../test/phone-pages/kitchen.ts";

const REPO = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "kitchen-shots-")));
mkdirSync(out, { recursive: true });
const found = findChrome();
if (!("bin" in found)) throw new Error(found.why);
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
const { build } = await import("vite");
await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });

const box = await sandbox();
configure(box, (c) => { copyDemo.config!(c, box); c.instance = { product: "Sample OS", owner: "Priya", pronoun: "she" }; });
await copyDemo.seed!(box);
// one change the owner's OS took and said no to, one still on its way
const data = (f: string) => join(box.dir, "data", f);
const feed = JSON.parse(readFileSync(data("family-feed.json"), "utf8")), kitchen = JSON.parse(readFileSync(data("kitchen-feed.json"), "utf8"));
const tacos = kitchen.store.dishes.find((d: any) => d.name === "Turkey tacos");
const now = Date.now(), iso = (ms: number) => new Date(ms).toISOString();
writeFileSync(data("family-copy.json"), JSON.stringify({ seq: 2, changes: [
  { seq: 1, id: "aaaaaaaaaaa1", at: iso(now - 120_000), kind: "kitchen", action: { kind: "dish.edit", id: tacos.id, rev: tacos.rev, dish: { ...tacos, note: "Extra lime" } } },
  { seq: 2, id: "aaaaaaaaaaa2", at: iso(now - 10_000), kind: "kitchen", action: { kind: "leftover", what: "Chicken soup" } },
] }), { mode: 0o600 });
feed.cursor = 1; kitchen.cursor = 1;
feed.results = [{ id: "aaaaaaaaaaa1", seq: 1, kind: "kitchen", ok: false, why: "Someone changed Turkey tacos since you opened it. Look again, then make your change.", at: iso(now - 60_000) }];
writeFileSync(data("family-feed.json"), JSON.stringify(feed), { mode: 0o600 });
writeFileSync(data("kitchen-feed.json"), JSON.stringify(kitchen), { mode: 0o600 });

const srv = await start(box, { BWOS_DIST: dist, BWOS_FAMILY_SYNC_KEY: SYNC_KEY });
const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
try {
  for (const [name, size, look] of [["phone", { width: 390, height: 1800 }, { scale: 2, mobile: true }], ["desktop", { width: 1440, height: 1400 }, {}]] as const) {
    const page = await chrome.newPage(size, look);
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    await page.goto(`${box.base}/?family=kitchen`);
    await page.waitFor(`document.querySelector(".kit-tonight")`, "the kitchen page", 20_000);
    await new Promise((r) => setTimeout(r, 800));
    writeFileSync(join(out, `kitchen-copy-${name}.png`), await page.shot());
    await page.close();
  }
  console.log(out);
} finally {
  await chrome.close();
  await stop(srv);
  rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(dist, { recursive: true, force: true });
}
