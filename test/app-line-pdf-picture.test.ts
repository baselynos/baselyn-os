import assert from "node:assert/strict";
import childProcess, { type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PDFDocument } from "@cantoo/pdf-lib";
import { pdfPicture } from "../server/app-line/pdf-picture.ts";

const skip = process.platform !== "linux" && "PDF preview uses the Linux memory limiter";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "bwos-pdf-picture-"));
  const doc = await PDFDocument.create();
  doc.addPage([600, 800]);
  const path = join(dir, "sample.pdf"), data = await doc.save();
  await writeFile(path, data);
  const handle = await open(path);
  t.after(async () => { await handle.close(); await rm(dir, { recursive: true, force: true }); });
  return () => pdfPicture(handle.fd, data.length, 480);
}

// Run the real child command and capture its exit. A preload forces the condition without adding a production switch.
function intercept(t: TestContext, preload: string) {
  const spawn = childProcess.spawn;
  const children: ChildProcess[] = [];
  const hook = t.mock.method(childProcess, "spawn", (bin, args, options) => {
    const node = args.indexOf(process.execPath);
    const program = `data:text/javascript;base64,${Buffer.from(preload).toString("base64")}`;
    const argv = [...args.slice(0, node + 1), "--import", program, ...args.slice(node + 1)];
    const child = spawn(bin, argv, options);
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { for (const child of children) child.kill("SIGKILL"); hook.mock.restore(); syncBuiltinESMExports(); });
  return children;
}

test("PDF renders that exceed their deadline are killed, and at most two can run at once", { skip, timeout: 4000 }, async (t) => {
  const draw = await fixture(t);
  const children = intercept(t, 'process.stdout.write("drawing"); setInterval(() => {}, 1000); await new Promise(() => {});');
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pictures = Promise.all([draw(), draw()]);
  assert.equal(children.length, 2);
  const exits = Promise.all(children.map((child) => once(child, "close")));
  const ready = await Promise.all(children.map((child) => once(child.stdout!, "data")));
  assert.deepEqual(ready.map(([data]) => data.toString()), ["drawing", "drawing"]);
  assert.equal(await draw(), undefined);
  t.mock.timers.tick(9999);
  assert.ok(children.every((child) => !child.killed));
  t.mock.timers.tick(1);
  assert.deepEqual(await pictures, [null, null]);
  assert.deepEqual(await exits, [[null, "SIGKILL"], [null, "SIGKILL"]]);
});

test("a missing canvas binding gives no PDF preview", { skip }, async (t) => {
  const draw = await fixture(t);
  assert.ok(await draw(), "the fixture renders with the installed canvas");
  intercept(t, `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "@napi-rs/canvas") throw Object.assign(new Error("Canvas unavailable in this test"), { code: "MODULE_NOT_FOUND" });
      return next(specifier, context);
    } });
  `);
  assert.equal(await draw(), null);
});
