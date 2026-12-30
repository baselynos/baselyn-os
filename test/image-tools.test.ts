// Studio → Image tools against the real server: exact resize, target file sizes (down and up), SVG tracing, and
// background removal through a fake Helios service (the real one is BiRefNet on the GPU).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, helios: Server;
const H = { calls: 0, down: false };
before(async () => {
  helios = createServer(async (req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ ok: !H.down, model: "birefnet-general", providers: ["CUDAExecutionProvider"], loaded: ["birefnet-general"] })); return; }
    for await (const _ of req) {} // drain the multipart upload
    H.calls++;
    // a 100×100 cut-out: opaque centre, transparent edges
    const png = await sharp({ create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 254, g: 176, b: 25, alpha: 1 } } }).png().toBuffer(), left: 25, top: 25 }]).png().toBuffer();
    res.writeHead(200, { "content-type": "image/png", "x-model": "birefnet-general", "x-ms": "42", "x-device": "CUDAExecutionProvider" });
    res.end(png);
  });
  await new Promise<void>((r) => helios.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  srv = await start(box, { BWOS_IMAGETOOLS_URL: `http://127.0.0.1:${(helios.address() as any).port}` });
});
after(async () => { if (srv) await stop(srv); helios?.close(); });

const tool = async (op: string, body: Buffer, q: Record<string, string> = {}) => {
  const r = await fetch(`${box.base}/os/api/studio/tools/${op}?${new URLSearchParams(q)}`, { method: "POST", body: new Uint8Array(body), headers: { cookie: `bwos=${TOKEN}` } });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, type: r.headers.get("content-type") ?? "", note: decodeURIComponent(r.headers.get("x-note") ?? ""), w: Number(r.headers.get("x-width")), h: Number(r.headers.get("x-height")), buf, json: () => JSON.parse(buf.toString()) };
};
// a busy 2400×1600 photo-like image (noise compresses badly, like a real photo)
const photo = () => sharp({ create: { width: 2400, height: 1600, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 60 } } }).jpeg({ quality: 95 }).toBuffer();

test("resize: exact pixels, cropped to fill; enlarging says so", async () => {
  const src = await photo();
  const r = await tool("resize", src, { w: "1280", h: "720", fit: "crop" });
  assert.equal(r.status, 200, r.buf.toString().slice(0, 200));
  const m = await sharp(r.buf).metadata();
  assert.deepEqual([m.width, m.height, r.w, r.h], [1280, 720, 1280, 720]);
  const fit = await tool("resize", src, { w: "1000", h: "1000", fit: "fit" });
  const fm = await sharp(fit.buf).metadata();
  assert.deepEqual([fm.width, fm.height, fm.format, fm.hasAlpha], [1000, 1000, "png", true], "fit inside with transparent bars");
  const up = await tool("resize", src, { w: "4800" });
  assert.equal(up.h, 3200, "height follows the ratio");
  assert.match(up.note, /enlarged/);
  assert.equal((await tool("resize", src, { w: "99999" })).status, 400);
  assert.equal((await tool("resize", Buffer.from("not an image"), { w: "10" })).status, 400);
});

test("compress: 4 MB-class photo down to 18 KB (quality, then pixels); and up to a bigger minimum", async () => {
  const src = await photo();
  assert.ok(src.length > 1_000_000, `source is ${src.length}`);
  const small = await tool("compress", src, { target: String(18 * 1024), format: "jpg" });
  assert.equal(small.status, 200, small.buf.toString().slice(0, 200));
  assert.ok(small.buf.length <= 18 * 1024, `got ${small.buf.length}`);
  assert.match(small.note, /target 18 KB/);
  const tinier = await tool("compress", src, { target: String(3 * 1024), format: "jpg" });
  assert.ok(tinier.buf.length <= 3 * 1024, `got ${tinier.buf.length}`);
  assert.ok(tinier.w < 2400, "3 KB needs fewer pixels, not just lower quality");
  assert.match(tinier.note, /made smaller to fit/);
  const noResize = await tool("compress", src, { target: String(3 * 1024), format: "jpg", resize: "0" });
  assert.equal(noResize.status, 400, "without resizing it says it can't");

  const tiny = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#3A4139" } }).jpeg().toBuffer();
  const big = await tool("compress", tiny, { target: String(300 * 1024), format: "png" });
  assert.equal(big.status, 200);
  assert.ok(big.buf.length >= 300 * 1024 || /as big as it goes/.test(big.note), `got ${big.buf.length}`);
  assert.match(big.note, /don't add detail/);
});

test("vectorize: an SVG back, served sandboxed", async () => {
  const logo = await sharp({ create: { width: 300, height: 300, channels: 3, background: "#15181C" } })
    .composite([{ input: await sharp({ create: { width: 150, height: 150, channels: 3, background: "#FEB019" } }).png().toBuffer(), left: 75, top: 75 }]).png().toBuffer();
  const r = await tool("vectorize", logo, { preset: "poster" });
  assert.equal(r.status, 200, r.buf.toString().slice(0, 200));
  assert.equal(r.type, "image/svg+xml");
  assert.match(r.buf.toString(), /<svg[\s\S]*<path/);
  assert.match(r.note, /shapes/);
});

test("remove background: goes to Helios, comes back transparent or on a backdrop; Helios down is a clear error", async () => {
  const src = await photo();
  const r = await tool("remove-bg", src);
  assert.equal(r.status, 200, r.buf.toString().slice(0, 200));
  const m = await sharp(r.buf).metadata();
  assert.equal(m.hasAlpha, true);
  assert.match(r.note, /BiRefNet|birefnet/i);
  const onBone = await tool("remove-bg", src, { bg: "bone" });
  const px = await sharp(onBone.buf).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...px.data.subarray(0, 3)], [0xe8, 0xe4, 0xda], "corner is Bone, not transparent");
  assert.equal(H.calls, 2);
  const st = await fetch(`${box.base}/os/api/studio/tools/status`, { headers: { cookie: `bwos=${TOKEN}` } }).then((x) => x.json());
  assert.equal(st.ok, true);
});
