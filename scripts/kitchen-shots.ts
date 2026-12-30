// Screenshots of Family → Kitchen with made-up data (test/phone-pages/kitchen.ts), for a hand-over or a looks review:
// the owner's OS and a family copy, at desktop and phone width, in the dark theme, the light theme and a soft skin
// (skins/example-soft), and a day-one kitchen with nothing in it yet. Starts throwaway OSes, builds the UI into a
// scratch folder, and writes PNGs into the folder given (default: a new one in the system's temp folder).
//   node scripts/kitchen-shots.ts [out folder]
// (scripts/kitchen-copy-shots.ts makes only the family copy's two.)
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { configure, sandbox, start, stop, TOKEN, type Box } from "../test/helpers.ts";
import { findChrome, launch } from "../test/cdp.ts";
import { copyDemo, demo, SYNC_KEY } from "../test/phone-pages/kitchen.ts";

const REPO = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "kitchen-shots-")));
mkdirSync(out, { recursive: true });
const found = findChrome();
if (!("bin" in found)) throw new Error(found.why);
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
const { build } = await import("vite");
await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
const chrome = await launch(found.bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);

type Size = { width: number; height: number };
const PHONE = { width: 390, height: 844 }, PHONE_ALL = { width: 390, height: 5600 }, DESK = { width: 1440, height: 3300 };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Shot = { file: string; size: Size; theme?: "light" | "dark"; open?: string };
/** One throwaway OS, its shots, then it's gone. `theme`: what this browser picked (none: the OS's default); `open`: a
 *  button pressed first, by its words. */
async function os(name: string, setup: (box: Box) => void | Promise<void>, env: (box: Box) => NodeJS.ProcessEnv, shots: Shot[]) {
  const box = await sandbox();
  await setup(box);
  const srv = await start(box, { BWOS_DIST: dist, ...env(box) });
  try {
    for (const s of shots) {
      const page = await chrome.newPage(s.size, s.size.width < 700 ? { scale: 2, mobile: true } : {});
      await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
      // a theme this browser picked: set on a page of the same address before the OS's own page loads
      if (s.theme) { await page.goto(`${box.base}/os/api/health`); await page.eval(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ theme: ${JSON.stringify(s.theme)} }))`); }
      await page.goto(`${box.base}/?family=kitchen`);
      await page.waitFor(`document.querySelector(".kit-tonight")`, "the kitchen page", 20_000);
      if (s.open) await page.eval(`[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(s.open)})?.click()`);
      await pause(900);
      // the throwaway OS's own notices (no Codex or Claude signed in there) aren't Kitchen's: off the shot
      await page.eval(`document.querySelectorAll(".nb-banner").forEach((b) => b.remove())`);
      writeFileSync(join(out, `${name}-${s.file}.png`), await page.shot());
      await page.close();
    }
  } finally {
    await stop(srv);
    rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
const named = (c: any) => { c.instance = { product: "Sample OS", owner: "Nadia", pronoun: "she" }; };
/** The owner's OS with the made-up kitchen (shopping tomorrow, so the clean-out is up). */
const owner = (more: (c: any) => void = () => {}) => (box: Box) => { configure(box, (c) => { demo.config!(c, box); named(c); more(c); }); return demo.seed!(box); };
const ownerEnv = (box: Box) => demo.env!(box) as NodeJS.ProcessEnv;

try {
  await os("owner", owner(), ownerEnv, [{ file: "desktop", size: DESK }, { file: "phone-first-screen", size: PHONE }, { file: "phone-whole", size: PHONE_ALL }, { file: "phone-cleanout-open", size: PHONE_ALL, open: "Open" }]);
  await os("owner-light", owner(), ownerEnv, [{ file: "desktop", size: DESK, theme: "light" }, { file: "phone-whole", size: PHONE_ALL, theme: "light", open: "Open" }]);
  await os("owner-soft-skin", owner((c) => { c.skin = join(REPO, "skins/example-soft"); }), ownerEnv, [{ file: "desktop", size: DESK }, { file: "phone-whole", size: PHONE_ALL, open: "Open" }, { file: "desktop-dark", size: DESK, theme: "dark" }]);
  // day one: Kitchen just switched on, no dishes, nothing planned
  await os("day-one", (box) => { configure(box, (c) => { demo.config!(c, box); named(c); }); writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: { "sample-family": [] } })); }, ownerEnv,
    [{ file: "desktop", size: DESK }, { file: "phone-whole", size: PHONE_ALL }]);

  // her copy: one change still on its way, and one the owner's OS said no to
  await os("copy", async (box) => {
    configure(box, (c) => { copyDemo.config!(c, box); c.instance = { product: "Sample OS", owner: "Priya", pronoun: "she" }; });
    await copyDemo.seed!(box);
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
  }, () => ({ BWOS_FAMILY_SYNC_KEY: SYNC_KEY }), [{ file: "desktop", size: DESK }, { file: "phone-first-screen", size: PHONE }, { file: "phone-whole", size: PHONE_ALL }]);
  console.log(out);
} finally {
  await chrome.close();
  rmSync(dist, { recursive: true, force: true });
}
