import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { start, stop } from "./helpers.ts";
import { call, linkedTo, outFile, sealFrom, side, standIn, thread } from "./messages-kit.ts";

import { envelopeOf, fp, open } from "../server/messages-crypto.ts";

const path = (link: string) => "/os/api/messages/people/" + link;

test("concurrent repeats agree, changed input is refused, and the same operation is independent on a different link", async t => {
  const os = await side("Fern", { BWOS_MESSAGES_LIVE_MAX: "4" });
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const operation = randomUUID();
  const a = await linkedTo(os, standIn("Piper")), b = await linkedTo(os, standIn("Lane"));
  const body = { operation, text: "A sample for https://example.test/field" };
  const results = await Promise.all(Array.from({ length: 8 }, () => os.api.post(path(a.link) + "/text-once", body)));
  const original = results[0].data;
  assert.equal(original.status, "accepted");
  for (const { data } of results) assert.deepEqual(data, original);
  assert.equal((await thread(os, a.link)).items.length, 1);
  const other = (await os.api.post(path(b.link) + "/text-once", body)).data;
  assert.equal(other.status, "accepted");
  assert.notEqual(other.item.id, original.item.id);
  for (let i = 0; i < 6; i++) {
    assert.equal((await os.api.post(path(a.link) + "/text", { text: "A later sample" })).status, 200);
  }
  assert.ok(!(await thread(os, a.link)).items.slice(-3).some((item: any) => item.id === original.item.id));
  assert.deepEqual((await os.api.post(path(a.link) + "/text-once", body)).data, original);
  assert.deepEqual((await os.api.post(path(a.link) + "/text-once", { ...body, text: body.text + " " })).data,
    { status: "refused", reason: "send-changed" });
  assert.equal((await os.api.del(path(a.link) + "?forget=1")).status, 200);
  assert.ok(!readdirSync(join(os.data, "messages")).some(name => name.startsWith("sends-" + a.link + "-")));
  assert.deepEqual((await os.api.post(path(a.link) + "/text-once", body)).data,
    { status: "refused", reason: "destination" });
});

for (const cut of [1, 2, "text-journal-cleanup"] as const) {
  test(`a crash at ${cut} recovers one message and its original queue position by lookup`, async t => {
    const os = await side("Reed");
    t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
    const peer = standIn("Lark"), { link } = await linkedTo(os, peer);
    const body = { operation: randomUUID(), text: "A sample that outlives its reply." };
    const before = outFile(os, link)?.next ?? 1;
    await stop(os.srv);
    const crash = typeof cut === "number" ? { BWOS_MESSAGES_CRASH_AFTER: String(cut) } : { BWOS_MESSAGES_CRASH_AT: cut };
    os.srv = await start(os.box, { ...os.env, ...crash });
    const crashed = once(os.srv, "exit");
    await assert.rejects(os.api.post(path(link) + "/text-once", body));
    assert.equal((await crashed)[1], "SIGKILL");
    os.srv = await start(os.box, os.env);
    const recovered = await os.api.post(path(link) + "/text-result", body);
    assert.equal(recovered.data.status, "accepted");
    const rows = (await thread(os, link)).items;
    assert.deepEqual(rows.map((r: any) => r.id), [recovered.data.item.id]);
    const out = outFile(os, link);
    assert.equal(out.next, before + 1);
    assert.equal(out.items.filter((entry: any) => entry.seq === before).length, 1);
    assert.deepEqual((await os.api.post(path(link) + "/text-once", body)).data, recovered.data);
  });
}

test("full queue and malformed text give bounded refusals; an earlier refusal is stable after room opens", async t => {
  const os = await side("Cedar", { BWOS_MESSAGES_QUEUE_MAX: "2" });
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const peer = standIn("Oak"), { link } = await linkedTo(os, peer);
  const send = (text: string, operation = randomUUID()) => os.api.post(path(link) + "/text-once", { text, operation });
  assert.deepEqual((await send(" ")).data, { status: "refused", reason: "text-empty" });
  assert.deepEqual((await send("a".repeat(8001))).data, { status: "refused", reason: "text-length" });
  while ((outFile(os, link)?.items.length ?? 0) < 2) assert.equal((await send("A holding message.")).data.status, "accepted");
  const before = outFile(os, link), operation = randomUUID();
  const attempt = (await send("Queue sample", operation)).data;
  assert.deepEqual(attempt, { status: "refused", reason: "queue" });
  assert.deepEqual(outFile(os, link), before);
  const who = { sign: peer.sign, link };
  const inbox = await call(os.box.base, "/inbox", who, { after: 0, wait: 0 });
  assert.equal((await call(os.box.base, "/ack", who, { q: inbox.data.q, upTo: inbox.data.items.at(-1).seq })).status, 200);
  assert.deepEqual((await send("Queue sample", operation)).data, attempt);
  assert.equal((await send("Queue sample")).data.status, "accepted");
});

test("storage and unsupported media refusals leave no chat row or queue entry", async t => {
  const os = await side("Fog", { BWOS_MESSAGES_QUOTA: "1" });
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const { link } = await linkedTo(os, standIn("Dune"));
  const before = outFile(os, link);
  const operation = { text: "Room check", operation: randomUUID() };
  const result = await os.api.post(path(link) + "/text-once", operation);
  assert.deepEqual(result.data, { status: "refused", reason: "storage" });
  const file = { name: "Sample.bin", mime: "application/octet-stream", data: Buffer.from("fake").toString("base64"), size: 4, offset: 0 };
  assert.deepEqual((await os.api.post(path(link) + "/upload", { ...file, sendResult: true })).data, { status: "refused", reason: "file-type" });
  assert.deepEqual((await os.api.post(path(link) + "/upload", { ...file, mime: "image/png", sendResult: true })).data, { status: "refused", reason: "storage" });
  assert.equal((await os.api.post(path(link) + "/upload", file)).status, 400);
  assert.deepEqual((await os.api.post(path(link) + "/upload",
    { ...file, name: "x".repeat(181), mime: "image/png", sendResult: true })).data, { status: "refused", reason: "file-name" });
  assert.deepEqual((await thread(os, link)).items, []);
  assert.deepEqual(outFile(os, link), before);
  await stop(os.srv);
  const { BWOS_MESSAGES_QUOTA: _cap, ...roomAgain } = os.env;
  os.srv = await start(os.box, roomAgain);
  assert.deepEqual((await os.api.post(path(link) + "/text-result", operation)).data, { status: "unknown" });
  assert.deepEqual((await thread(os, link)).items, [], "the lookup cannot send after room comes back");
  assert.deepEqual(outFile(os, link), before);
});

test("distinct simultaneous operations in one bucket survive with all their receipts", async t => {
  const os = await side("Wren");
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const { link } = await linkedTo(os, standIn("Aspen"));
  const byBucket = new Map<string, string>();
  let pair: [string, string] | undefined;
  // The browser owner scope is intentionally part of the hash used by the route.
  for (let i = 0; i <= 256; i++) {
    const operation = "sample-operation-" + i;
    const bucket = createHash("sha256").update(JSON.stringify(["owner:owner", operation])).digest("hex").slice(0, 2);
    const earlier = byBucket.get(bucket);
    if (earlier) { pair = [earlier, operation]; break; }
    byBucket.set(bucket, operation);
  }
  assert.ok(pair);
  const payloads = pair.map((operation, n) => ({ operation, text: "Distinct sample " + n }));
  const results = await Promise.all(payloads.map(body => os.api.post(path(link) + "/text-once", body)));
  assert.ok(results.every(result => result.data.status === "accepted"));
  assert.equal(new Set(results.map(result => result.data.item.id)).size, 2);
  assert.equal(readdirSync(join(os.data, "messages")).filter(name => name.startsWith("sends-" + link)).length, 1);
  for (const [index, body] of payloads.entries())
    assert.deepEqual((await os.api.post(path(link) + "/text-result", body)).data, results[index].data);
});

test("projected queue and row growth are checked within the remaining 600 bytes and receipts count toward quota", async t => {
  const os = await side("Grove");
  const folder = join(os.data, "messages");
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const { link } = await linkedTo(os, standIn("Ivy"));
  const used = () => readdirSync(folder).reduce((bytes, name) => bytes + statSync(join(folder, name)).size, 0);
  const cap = used() + 600;
  await stop(os.srv);
  os.srv = await start(os.box, { ...os.env, BWOS_MESSAGES_QUOTA: String(cap) });
  const body = { operation: randomUUID(), text: "x".repeat(8000) };
  assert.deepEqual((await os.api.post(path(link) + "/text-once", body)).data, { status: "refused", reason: "storage" });
  assert.deepEqual((await thread(os, link)).items, []);
  assert.ok(used() <= cap);
  assert.ok(readdirSync(folder).some(name => name.startsWith("sends-" + link)), "only a compact refusal fits");
  assert.equal((await os.api.post(path(link) + "/text", body)).status, 507);
  await stop(os.srv);
  os.srv = await start(os.box, os.env);
  assert.deepEqual((await os.api.post(path(link) + "/text-result", body)).data, { status: "refused", reason: "storage" });
  assert.equal((await os.api.post(path(link) + "/text-once", { ...body, operation: randomUUID() })).data.status, "accepted");
});

test("showing only new rows marks neither unseen rows in that page nor older archived rows", async t => {
  const os = await side("Holly", { BWOS_MESSAGES_LIVE_MAX: "4" });
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const peer = standIn("Leaf"), { link, pin, hostBox } = await linkedTo(os, peer);
  const envs = Array.from({ length: 7 }, (_, i) => sealFrom(peer,
    { link, toFp: fp(pin), toBox: hostBox, n: i + 1, fields: { kind: "text", text: "Sample row " + i } }));
  const who = { sign: peer.sign, link };
  assert.equal((await call(os.box.base, "/send", who, { box: peer.boxKey, envs })).status, 200);
  const newest = (await os.api.get(path(link) + "?limit=2")).data;
  const shown = newest.items.at(-1);
  assert.equal((await os.api.post(path(link) + "/read", { ids: [shown.id] })).status, 200);
  const all = await thread(os, link);
  assert.equal(all.read, 0);
  assert.equal(all.person.unread, 6);
  assert.deepEqual(all.items.filter((row: any) => row.mine?.readAt).map((row: any) => row.id), [shown.id]);
  const earlier = (await os.api.get(path(link) + "?limit=2&before=" + newest.items[0].seq)).data;
  assert.deepEqual(earlier.items.map((row: any) => row.seq), [4, 5]);
  const archived = all.items[0];
  assert.equal((await os.api.post(path(link) + "/read", { ids: [archived.id] })).status, 200);
  assert.deepEqual((await thread(os, link)).items.filter((row: any) => row.mine?.readAt).map((row: any) => row.id), [archived.id, shown.id]);
});

test("legacy reads advance across individually read rows without repeating receipts or opening pages below the cursor", async t => {
  const dir = mkdtempSync(join(tmpdir(), "messages-archive-reads-")), log = join(dir, "reads");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preloader = join(dir, "observe.mjs");
  writeFileSync(preloader, String.raw`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const open = fs.openSync;
    fs.openSync = (name, ...args) => {
      if (typeof name === "string" && /\.older-\d+\.json$/.test(name) && typeof args[0] === "number" &&
          !(args[0] & (fs.constants.O_WRONLY | fs.constants.O_RDWR)))
        fs.appendFileSync(${JSON.stringify(log)}, name.split("/").at(-1) + "\n");
      return open(name, ...args);
    };
    syncBuiltinESMExports();
  `);
  const os = await side("Iris", { BWOS_MESSAGES_LIVE_MAX: "4", NODE_OPTIONS: "--import=" + preloader });
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  const peer = standIn("Bay"), { link, pin, hostBox } = await linkedTo(os, peer);
  const envs = Array.from({ length: 9 }, (_, i) => sealFrom(peer,
    { link, toFp: fp(pin), toBox: hostBox, n: i + 1, fields: { kind: "text", text: "Read fixture " + i } }));
  const who = { sign: peer.sign, link };
  assert.equal((await call(os.box.base, "/send", who, { box: peer.boxKey, envs })).status, 200);
  const mark = async (body: unknown) => {
    const result = await os.api.post(path(link) + "/read", body);
    assert.equal(result.status, 200);
    return result.data.read;
  };
  const ids = [...envs.slice(1, 5), ...envs.slice(7)].map(env => env.id);
  assert.equal(await mark({ ids }), 0);
  writeFileSync(log, "");
  assert.equal(await mark({ ids }), 0);
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [`thread-${link}.older-1.json`],
    "four already marked archived IDs read their page once");
  assert.equal(await mark({ upTo: 7 }), 9);
  const firstPage = join(os.data, "messages", `thread-${link}.older-1.json`);
  const original = readFileSync(firstPage);
  writeFileSync(firstPage, "Synthetic unreadable page");
  try {
    assert.equal(await mark({ ids: envs.map(row => row.id) }), 9);
  } finally { writeFileSync(firstPage, original); }
  const inbox = await call(os.box.base, "/inbox", who, { after: 0, wait: 0 });
  const receipts = inbox.data.items.map((row: any) => JSON.parse(open(envelopeOf(row.env)!,
    id => id === peer.boxKey.id ? peer.box : null, pin).body.toString())).filter((body: any) => body.what === "read");
  assert.deepEqual(receipts.flatMap((body: any) => body.ids).sort(), envs.map(env => env.id).sort());
});
