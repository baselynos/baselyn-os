// A big JSON answer (a 1,000-song Music list, the 3,854-row Songs database) goes gzipped to a browser that says it takes
// gzip, and plain to one that doesn't; small answers stay plain (Kira, 2026-11-03: her OS "loading slow" on the LAN).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { gunzipSync } from "node:zlib";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { pages: true }; });
  srv = await start(box);
});
after(async () => { if (srv) await stop(srv); });

/** The raw bytes and headers, as they come over the wire (fetch would unzip them). */
const raw = (path: string, encoding?: string) => new Promise<{ status: number; headers: Record<string, any>; body: Buffer }>((ok, no) => {
  const req = request(box.base + path, { headers: { cookie: `bwos=${TOKEN}`, ...(encoding ? { "accept-encoding": encoding } : {}) } }, (res) => {
    const parts: Buffer[] = [];
    res.on("data", (c) => parts.push(c)).on("end", () => ok({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) })).on("error", no);
  });
  req.on("error", no).end();
});

test("a big answer is gzipped for a browser that takes it, plain otherwise; a small one is always plain", async () => {
  const api = client(box);
  // ~70 KB of notes, in 600 short paragraphs
  const body = Array.from({ length: 600 }, (_, i) => ({ id: `b${i}`, type: "text", text: `Every song she saved, its album, its year and its cover, ${i}.` }));
  const page = (await api.post("/os/api/pages", { title: "Long notes", body })).data;
  assert.ok(page.id, JSON.stringify(page).slice(0, 200));
  const zipped = await raw(`/os/api/pages/${page.id}`, "gzip, deflate, br");
  assert.equal(zipped.status, 200);
  assert.equal(zipped.headers["content-encoding"], "gzip");
  assert.equal(zipped.headers.vary, "accept-encoding");
  assert.equal(Number(zipped.headers["content-length"]), zipped.body.length);
  const text = gunzipSync(zipped.body).toString("utf8");
  assert.ok(zipped.body.length < text.length / 4, `${zipped.body.length} bytes for ${text.length}`);
  assert.equal(JSON.parse(text).id, page.id);
  const plain = await raw(`/os/api/pages/${page.id}`);
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(plain.body.toString("utf8"), text, "the same answer either way");
  const refused = await raw(`/os/api/pages/${page.id}`, "gzip;q=0, identity;q=1");
  assert.equal(refused.headers["content-encoding"], undefined, "gzip;q=0 means not gzip");
  const small = await raw("/os/api/pages", "gzip");
  assert.equal(small.headers["content-encoding"], undefined, "a small answer isn't worth zipping");
});
