// Load the browser helpers with the same import resolution as the owner page.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type ViteDevServer } from "vite";

let vite: ViteDevServer;
let media: typeof import("../src/lib/message-files.ts");
before(async () => {
  vite = await createServer({ configFile: false, logLevel: "silent", appType: "custom",
    server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } });
  media = await vite.ssrLoadModule("/src/lib/message-files.ts") as typeof media;
});
after(async () => { await vite?.close(); });

for (const [mime, type, extension] of [
  ["image/svg+xml", "application/octet-stream", "bin"],
  ["text/html", "application/octet-stream", "bin"],
  ["toString", "application/octet-stream", "bin"],
  ["image/png", "image/png", "png"],
]) test("original type and download name for " + mime, async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: "YQ==", offset: 1, size: 1, mime }));
  const file = { id: "picture", mime, name: "Print.png", size: 1, preview: true };
  const blob = await media.readMessageFile("/fixture", file, new AbortController().signal, assert.fail);
  assert.equal(blob.type, type);
  assert.equal(media.saveName(file.name, mime), "Print." + extension);
});

test("a full-size still is one JPEG read, independent of the original type", async t => {
  const read = t.mock.method(globalThis, "fetch", async () => Response.json({
    data: Buffer.alloc(96000).toString("base64"), offset: 96000, size: 96000, mime: "image/jpeg",
  }));
  const file = { id: "picture", mime: "image/png", name: "Print.png", size: 2, preview: true };
  const blob = await media.readMessageFile("/fixture", file, new AbortController().signal, assert.fail, true);
  assert.equal(blob.type, "image/jpeg");
  assert.equal(blob.size, 96000);
  assert.equal(read.mock.callCount(), 1);
});

test("a legacy connection checks the number of picks before their combined size", () => {
  const big = new File([new Uint8Array(media.maxBytes + 1)], "Gallery.png", { type: "image/png" });
  for (const count of [2, 6]) assert.equal(media.selectionIssue(Array(count).fill(big), "", false),
    "This connection can send one file at a time.");
  assert.equal(media.selectionIssue([big], "", false), "Choose a supported picture, audio file or video up to 24 MB.");
});

test("a changed connection stops the next part for the right reason", async t => {
  const { albumUpload, albumStop } = await vite.ssrLoadModule("/src/lib/messages-album-browser.ts");
  const file = new File(["print"], "Cove.png", { type: "image/png" });
  const active = { state: "active", albums: true };
  for (const [change, unavailable, reason] of [
    [{ mismatch: { name: "Maple" } }, false, "identity"],
    [{ unconfirmed: 1 }, false, "identity"],
    [{ state: "keyChanged" }, false, "identity"],
    [{ state: "ended", albums: false }, false, "destination"],
    [{}, true, "destination"],
    [{ albums: false }, false, "single-only"],
  ] as const) {
    const job = albumUpload("/fixture", [file, file], "");
    let calls = 0;
    const mock = t.mock.method(globalThis, "fetch", async () => {
      calls++;
      return Response.json({ status: "ready", slots: [0, 1].map(i =>
        ({ transfer: "fixture-transfer-" + i, offset: 0, done: false })) });
    });
    const result = await job.run(new AbortController().signal, () => {}, () =>
      calls ? albumStop({ ...active, ...change }, unavailable) : albumStop(active, false));
    mock.mock.restore();
    assert.deepEqual(result, { status: "refused", reason });
    assert.equal(calls, 1);
  }
});
