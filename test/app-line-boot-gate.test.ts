// With the phone line switched off, none of the phone pages' code is loaded or run: not at start-up, not on a timer.
// It is loaded the first time a phone asks, once the line is switched on (also when that happens while the OS runs).
// The OS is started with a hook that writes down every module it loads (test/phone-pages/loaded.mjs).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { phone } from "./phone-pages/demo.ts";

const hook = join(import.meta.dirname, "phone-pages", "loaded.mjs");
// the kit, the registry, and every area's page (slow.ts holds only the read limits the rest of the line uses too)
const PAGES = /\/server\/app-line\/pages\/(?!slow\.ts$)[a-z-]+\.ts$/;

function watchStartup(root: string) {
  const marker = join(root, "pid"), hook = join(root, "startup.cjs");
  writeFileSync(hook, `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid));`);
  return {
    pid: () => existsSync(marker) ? Number(readFileSync(marker, "utf8")) : null,
    env: () => ({ NODE_OPTIONS: `--require=${hook}` }),
  };
}

function stopLeakedFixture(pid: number | null) {
  if (pid === null) return;
  try { process.kill(pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}

test("phone line off: no modules or socket at startup, and the listener follows the switch", { timeout: 120_000 }, async () => {
  let file = "";
  const loaded = () => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  let atStart: string[] = [], hadSocket = false, hadStore = false;
  const socket = (dir: string) => join(dir, "data", "app-line", "sockets", "os.sock");
  const os = await phone({
    config(cfg) { cfg.features = { ...cfg.features, appLine: false }; },
    env: (box) => ({ BWOS_LOADED_FILE: (file = join(box.dir, "loaded.txt")), NODE_OPTIONS: `--import=${hook}` }),
    async started(box, owner) {
      await new Promise((done) => setTimeout(done, 2500)); // (long enough for anything started on a short timer)
      atStart = loaded();
      hadSocket = existsSync(socket(box.dir));
      hadStore = existsSync(join(box.dir, "data", "app-line"));
      assert.equal((await owner.put("/os/api/features", { appLine: true })).status, 200); // switched on while the OS runs
      assert.deepEqual(loaded().filter((url) => PAGES.test(url)), [], "switching it on loads nothing by itself");
    },
  });
  try {
    assert.ok(atStart.some((url) => url.endsWith("/server/index.ts")), "the hook saw the OS's own modules load");
    assert.deepEqual(atStart.filter((url) => url.includes("/server/app-line/")), []);
    assert.equal(hadSocket, false);
    assert.equal(hadStore, false);
    assert.deepEqual(loaded().filter((url) => PAGES.test(url)), [], "pairing and booting a phone needs no page");
    assert.equal(existsSync(socket(os.box.dir)), true);
    assert.ok((await os.areas()).length > 0);
    const now = loaded().filter((url) => PAGES.test(url)).map((url) => url.split("/").at(-1));
    assert.ok(now.includes("kit.ts") && now.includes("index.ts") && now.includes("schedules.ts"), `the first ask for the areas loaded them: ${now.join(", ")}`);
    await os.feature("appLine", false);
    assert.equal(existsSync(socket(os.box.dir)), false);
    assert.equal((await os.owner.get("/os/api/app-line/devices")).status, 404);
    await os.feature("appLine", true);
    await os.redial();
    assert.ok((await os.areas()).length > 0, "the existing phone reconnects after a fresh listener starts");
  } finally { await os.stop(); }
});

test("the phone fixture refuses an overlong socket path before starting the OS", async () => {
  const root = mkdtempSync(join(tmpdir(), "bw-fixture-")), saved = process.env.TMPDIR;
  const watch = watchStartup(root), long = join(root, "a".repeat(110));
  mkdirSync(long);
  try {
    process.env.TMPDIR = long;
    await assert.rejects(phone({ env: watch.env }), /phone test socket path is too long/i);
    assert.equal(watch.pid(), null);
    assert.deepEqual(readdirSync(long), []);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    stopLeakedFixture(watch.pid());
    rmSync(root, { recursive: true, force: true });
  }
});

test("the phone fixture stops its server when setup fails after boot", async () => {
  const root = mkdtempSync(join(tmpdir(), "bw-fixture-")), watch = watchStartup(root);
  let dir: string | undefined;
  try {
    await assert.rejects(phone({ env: watch.env, started(box) { dir = box.dir; throw new Error("test setup failed"); } }), /test setup failed/);
    const pid = watch.pid();
    assert.ok(pid && dir);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(existsSync(dir), false);
  } finally {
    stopLeakedFixture(watch.pid());
    if (dir) rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
