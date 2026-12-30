import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync, readFileSync, readdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { AGENT_KEY, start, stop } from "./helpers.ts";
import { createRelay } from "../server/message-relay.ts";
import { ALBUM_BYTES, SLOT_BYTES } from "../server/message-blobs.ts";
import * as mc from "../server/messages-crypto.ts";
import { sweepAt, undoProbe, linksFile, outFile, sleep, call, sealFrom, linkedTo, listen, person, side, standIn, thread, until, VIEWER, yesJoin, type Side } from "./messages-kit.ts";

const base = "/os/api/messages";
async function pair(t: TestContext, relay = false, extra = {}, stall?: { release?: () => void }, upgrade = false, traffic?: number[][]) {
  const env: NodeJS.ProcessEnv = { BWOS_ALBUM_DELAY: "80", ...extra };
  const a = await side("River", env);
  t.after(() => stop(a.srv));
  if (relay) {
    const mail = createRelay(join(a.box.dir, "mail.db"));
    if (traffic) {
      const clients = new Map<unknown, number[]>();
      mail.prependListener("request", req => {
        if (req.url !== "/v1/sync") return;
        const key = req.headers["x-sign"];
        if (!clients.has(key)) { const times: number[] = []; clients.set(key, times); traffic.push(times); }
        const body: Buffer[] = [];
        req.on("data", bytes => body.push(bytes));
        req.on("end", () => {
          const data = JSON.parse(Buffer.concat(body).toString());
          if (!data.wake && data.send.some((e: mc.Envelope) => e.id.startsWith("album1_"))) clients.get(key)!.push(Number(req.headers["x-at"])); // when it was sent: on a busy machine a call can wait to be read
        });
      });
    }
    if (stall) {
      const dispatch = mail.listeners("request")[0];
      mail.off("request", dispatch);
      mail.on("request", (req, res) => {
        if (!stall.release && req.url === "/v1/sync" && Number(req.headers["content-length"]) > 100000) {
          stall.release = () => dispatch(req, res);
          return;
        }
        dispatch(req, res);
      });
    }
    t.after(() => { mail.closeAllConnections(); mail.close(); });
    env.BWOS_MESSAGES_RELAY = "http://127.0.0.1:" + await listen(mail);
    env.BWOS_MESSAGES_POLL_MS = "500";
    await stop(a.srv);
    Object.assign(a.env, env);
    a.srv = await start(a.box, a.env);
  }
  const b = await side("Maple", env);
  t.after(() => stop(b.srv));
  if (upgrade && process.env.B41_OLDER_OS) {
    await stop(b.srv);
    b.srv = await start(b.box, b.env, process.env.B41_OLDER_OS);
  }
  let id: string;
  if (relay) {
    for (const os of [a, b]) await os.api.put(base + "/network", { handle: os.name.toLowerCase(), mode: "public", presence: false, lastSeen: false });
    const [peer] = (await b.api.post(base + "/search", { query: "riv" })).data.people;
    id = (await b.api.post(base + "/connect", peer)).data.id;
    await until(() => person(a, id), p => p?.state === "asked", "request");
  } else {
    const invite = (await a.api.post(base + "/invites", { url: a.box.base })).data;
    id = (await b.api.post(base + "/join", yesJoin(invite.code))).data.person.id;
  }
  const path = base + "/people/" + id;
  await a.api.post(path + "/accept");
  if (upgrade) {
    await until(() => person(b,id), p => p?.state === "active", "older peer linked");
    await until(() => linksFile(a).links[0].advertised && !outFile(a,id)?.items.length, Boolean, "first advertisement sent");
    await sleep(1100);
    await stop(b.srv);
    if (!process.env.B41_OLDER_OS) {
      // The gate has no older checkout. Recreate its persisted state, after
      // both peers consumed the controls and only the newer one advertised.
      await stop(a.srv);
      for (const s of [a,b]) {
        const state = linksFile(s);
        delete state.links[0].albums;
        if (s === b) delete state.links[0].advertised;
        writeFileSync(join(privateDir(s), "links.json"), JSON.stringify(state));
      }
      a.srv = await start(a.box, a.env);
    }
    b.srv = await start(b.box, b.env);
  }
  for (const s of [a,b]) await until(() => person(s,id), p => !!p?.albums, "signed album support", 9000);
  return { a, b, id, path };
}
const pending = (s: Side) => JSON.parse(readFileSync(join(s.data, "messages/albums.json"), "utf8"));
const waitingJobs = (s: Side): any[] => existsSync(join(s.data, "messages/albums.json")) ? pending(s) : [];
async function upload(s: Side, path: string, data: Buffer[], mime = "image/png", restart = false) {
  const input = { operation: randomUUID(), note: "Together", files: data.map((d, i) => ({ name: "Pick " + i, mime, size: d.length })) };
  const call = async (action: string, p = {}) => (await s.api.post(path + "/album", { action, ...input, ...p })).data;
  const begin = await call("begin");
  assert.equal(begin.status, "ready");
  for (const [index, bytes] of data.entries()) {
    const transfer = begin.slots[index].transfer;
    for (let offset = 0; offset < bytes.length; offset += SLOT_BYTES) {
      const seq = offset / SLOT_BYTES;
      const got = await call("part", { transfer, seq, data: bytes.subarray(offset, offset + SLOT_BYTES).toString("base64") });
      assert.equal(got.next, seq + 1);
      if (restart && !seq && !index) {
        await stop(s.srv);
        s.srv = await start(s.box, s.env);
        const back = await call("begin");
        assert.equal(back.slots[0].offset, SLOT_BYTES);
        assert.ok(back.slots[0].transfer === transfer);
      }
    }
  }
  const result = await call("finish");
  assert.equal(result.status, "accepted", result.reason);
  assert.deepEqual(await call("finish"), result);
  assert.deepEqual(await call("result"), result);
  assert.equal((await call("finish", { note: "Changed" })).reason, "send-changed");
  return result.item;
}
async function delivered(a: Side, b: Side, id: string, msg: string) {
  const get = async (s: Side) => (await thread(s, id)).items.filter((r: any) => r.id === msg);
  const [row] = await until(() => get(b), r => r.length === 1, "verified album", process.env.BWOS_ALBUM_TIMING ? 150000 : 60000);
  await until(() => get(a), r => r.length === 1 && r[0].out.state === "delivered", "delivery mark");
  return row;
}
for (const relay of [false, true]) test("five pictures, one row, private previews and exact ranges " + (relay ? "through relay" : "direct"), async t => {
  const { a, b, id, path } = await pair(t, relay);
  const pictures = await Promise.all([1,2,3,4,5].map(i => sharp({ create: { width: 40*i, height: 50, channels: 3, background: "pink" } }).png().toBuffer()));
  const item = await upload(a, path, pictures);
  const row = await delivered(a, b, id, item.id);
  assert.equal(row.share.note, "Together");
  assert.deepEqual(row.attachments, item.attachments);
  assert.equal(new Set(row.attachments.map((f: any) => f.id)).size, 5);
  for (const [i, f] of row.attachments.entries()) {
    const url = path + "/items/" + item.id + "/album?file=" + f.id;
    for (const s of [a,b]) {
      const preview = (await s.api.get(url + "&preview=1")).data;
      assert.equal(preview.mime, "image/jpeg");
      assert.ok(preview.size <= 96000);
      assert.deepEqual(Buffer.from((await s.api.get(url + "&offset=10&length=20")).data.data, "base64"), pictures[i].subarray(10,30));
    }
    assert.equal((await b.api.raw("GET", url, undefined, { cookie: "bwos=" + VIEWER })).status, 403);
    assert.equal((await b.api.raw("GET", url, undefined, { authorization: "Bearer " + AGENT_KEY })).status, 403);
  }
  assert.equal((await thread(b,id)).items[0].mine, undefined);
  assert.equal((await thread(a,id)).items[0].out.openedAt, undefined);
  assert.equal((await thread(a,id)).items[0].out.watchedAt, undefined);
});
test("a restarted upload and a restarted file lane keep their offsets and let a text through", async t => {
  const { a, b, id, path } = await pair(t, false, { BWOS_ALBUM_DELAY: "400" });
  const bytes = wave(1100000);
  const item = await upload(b, path, [bytes], "audio/wav", true);
  await until(() => pending(b)[0]?.cursor ?? 0, n => n === 384000, "first signed window");
  await b.api.post(path + "/text", { text: "First" });
  await until(() => thread(a,id), page => page.items[0]?.text === "First", "text before file");
  for (const s of [b,a]) await stop(s.srv);
  const prefix = pending(a)[0].cursor;
  assert.ok(prefix >= 384000 && prefix < bytes.length);
  for (const s of [a,b]) s.srv = await start(s.box, s.env);
  const row = await delivered(b, a, id, item.id);
  const url = path + "/items/" + item.id + "/album?file=" + row.attachments[0].id;
  for (let n = 0; n < bytes.length; n += 96000) {
    const r = await a.api.get(url + "&offset=" + n);
    assert.deepEqual(Buffer.from(r.data.data, "base64"), bytes.subarray(n, n + 96000));
  }
});
test("legacy peer, caps, cancel, expiry and physical headroom", async t => {
  const { a, id, path } = await pair(t, false, { BWOS_ALBUM_LIFE: "500", BWOS_ALBUM_FREE: String(20*1024*1024) });
  const file = { name: "Sample", size: 100, mime: "audio/wav" };
  const input = { action: "begin", operation: randomUUID(), files: [file] };
  const post = async (p = {}, url = path) => (await a.api.post(url + "/album", { ...input, ...p })).data;
  const legacy = await linkedTo(a, standIn("Lark"));
  assert.equal((await post({}, base + "/people/" + legacy.link)).reason, "single-only");
  assert.equal((await post({ files: Array(6).fill(file) })).reason, "album-limit");
  assert.equal((await post({ files: [{ ...file, size: ALBUM_BYTES }, file] })).reason, "album-limit");
  assert.equal((await post({ files: [{ ...file, size: ALBUM_BYTES }] })).reason, "storage");
  assert.equal((await post()).status, "ready");
  assert.equal((await post({ action: "cancel" })).status, "cancelled");
  assert.deepEqual(pending(a), []);
  const before = await post();
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.notEqual((await post()).slots[0].id, before.slots[0].id);
  assert.equal(pending(a).length, 1);
  assert.equal((await thread(a,id)).items.length, 0);
});

if (process.env.BWOS_ALBUM_TIMING === "1") for (const relay of [false, true]) {
  test("24 MiB text latency " + (relay ? "relay" : "direct"), { timeout: 240000 }, async t => {
    const { a, b, id, path } = await pair(t, relay, { BWOS_ALBUM_DELAY: "1" });
    const times = async (phase: string) => {
      const elapsed: number[] = [];
      for (let i = 0; i < 6; i++) {
        const text = phase + i;
        const start = performance.now();
        assert.equal((await b.api.post(path + "/text", { text })).status, 200);
        while (!(await thread(a,id)).items.some((r: any) => r.text === text)) {
          if (performance.now() - start > 10000) throw new Error("Text timeout");
          await new Promise(resolve => setTimeout(resolve, 4));
        }
        elapsed.push(Math.round(performance.now() - start));
        if (phase === "loaded") assert.ok(pending(b).some((a: any) => a.stage === "send"));
      }
      t.diagnostic([relay ? "relay" : "direct", phase, ...elapsed].join(" "));
    };
    await times("idle");
    const item = await upload(b, path, [wave(ALBUM_BYTES)], "audio/wav");
    await until(() => pending(b)[0]?.cursor ?? 0, n => n > 0, "first file progress");
    await times("loaded");
    await delivered(b, a, id, item.id);
  });
}
function wave(bytes: number) {
  const b = Buffer.alloc(bytes, 0);
  b.write("RIFF"); b.writeUInt32LE(bytes - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34);
  b.write("data", 36); b.writeUInt32LE(bytes - 44, 40);
  return b;
}

test("a changed signed plan, corrupt ciphertext or a part inconsistent with the digest cannot publish", async t => {
  const os = await side("Fern");
  t.after(() => stop(os.srv));
  const peer = standIn("Willow"), { link, hostBox, pin } = await linkedTo(os, peer);
  const who = { link, sign: peer.sign };
  await call(os.box.base, "/inbox", who, { albums: 1, box: peer.boxKey, n: 1 });
  const send = (batch: mc.Envelope[]) => call(os.box.base, "/albums", who, { batch });
  const seal = (fields: Record<string, unknown>) => sealFrom(peer, { link, toFp: mc.fp(pin), toBox: hostBox,
    n: 2, id: "album1_" + mc.newId(), fields: { kind: "album", ...fields } });
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const bytes = wave(2000);
  const file = { name: "Clip", mime: "audio/wav", size: bytes.length, id: mc.newId(), sha: hash(bytes), jpeg: "" };
  const plan = { msg: mc.newId(), sent: Date.now(), note: "", files: [file] };
  const offer = seal({ plan, start: 0 });
  const part = (bytes: Buffer) => seal({ tag: hash(Buffer.from(JSON.stringify(plan))), file: file.id,
    msg: plan.msg, offset: 0, data: bytes.toString("base64") });
  const corrupt = (env: mc.Envelope) => ({ ...env, ct: (env.ct[0] === "A" ? "B" : "A") + env.ct.slice(1) });
  assert.equal((await send([corrupt(offer), part(bytes)])).status, 409);
  assert.equal((await send([offer, corrupt(part(bytes))])).status, 409);
  const wrong = Buffer.from(bytes); wrong[100] ^= 1;
  await send([offer, part(wrong)]);
  await until(() => pending(os).length, n => n === 0, "bad digest discarded");
  assert.equal((await thread(os, link)).items.length, 0);
  await send([offer, part(bytes)]);
  await until(() => thread(os, link), page => page.items.length === 1, "valid bytes after damaged batch");
});

test("a quota refusal or invalid image leaves no row and final refusal replays", async t => {
  const { a, path, id } = await pair(t, false, { BWOS_MESSAGES_QUOTA: "300000" });
  const input = { operation: randomUUID(), files: [{ name: "Pick", mime: "image/png", size: 3 }] };
  const post = async (action: string, body = {}) => (await a.api.post(path + "/album", { ...input, action, ...body })).data;
  assert.equal((await post("begin", { files: [{ ...input.files[0], size: 200000 }] })).reason, "storage");
  const { slots } = await post("begin");
  await post("part", { transfer: slots[0].transfer, seq: 0, data: "YWJj" });
  const result = await post("finish");
  assert.equal(result.reason, "file-read");
  assert.deepEqual(await post("result"), result);
  assert.deepEqual(await post("finish"), result);
  assert.deepEqual(pending(a), []);
  assert.equal((await thread(a, id)).items.length, 0);
});

test("a stalled relay file request never owns the text sync", async t => {
  const stall: { release?: () => void } = {};
  const { a, b, id, path } = await pair(t, true, {}, stall);
  const item = await upload(b, path, [wave(256000)], "audio/wav");
  await until(() => !!stall.release, Boolean, "stalled relay file request");
  await b.api.post(path + "/text", { text: "Carry on" });
  await until(() => thread(a,id), page => page.items[0]?.text === "Carry on", "text before release", 5000);
  stall.release!();
  await delivered(b, a, id, item.id);
});

test("filling the outbound allowance leaves room to receive from the same person", async t => {
  const { a, b, id, path } = await pair(t);
  const start = async () => (await a.api.post(path + "/album", {
    action: "begin", operation: randomUUID(), files: [{ name: "Pending", mime: "audio/wav", size: 2000 }],
  })).data;
  assert.equal((await start()).status, "ready");
  assert.equal((await start()).status, "ready");
  assert.equal((await start()).reason, "upload-busy");
  const item = await upload(b, path, [wave(2000)], "audio/wav");
  await delivered(b, a, id, item.id);
  assert.deepEqual(pending(a).map((j: any) => j.stage), ["upload", "upload"]);
});

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const privateDir = (s: Side) => join(s.data, "messages");
const artifacts = (s: Side) => readdirSync(privateDir(s)).filter(n => /^(thumb|blob)-/.test(n));
const png = () => sharp({ create: { width: 32, height: 32, channels: 3, background: "pink" } }).png().toBuffer();
async function fakePair(t: TestContext, env = {}) {
  const os = await side("Fern", env);
  t.after(() => stop(os.srv));
  const peer = standIn("Willow"), { link, hostBox, pin } = await linkedTo(os, peer);
  const who = { link, sign: peer.sign };
  await call(os.box.base, "/inbox", who, { albums: 1, box: peer.boxKey, n: 1 });
  const send = (batch: mc.Envelope[]) => call(os.box.base, "/albums", who, { batch });
  const seal = (fields: Record<string, unknown>) => sealFrom(peer, { link, toFp: mc.fp(pin), toBox: hostBox,
    n: 2, id: "album1_" + mc.newId(), fields: { kind: "album", ...fields } });
  function offer(bytes: Buffer, jpeg = "", msg = mc.newId(), mime = "image/png") {
    const file = { name: "Sample", mime, size: bytes.length, id: mc.newId(), sha: sha(bytes), jpeg };
    const plan = { msg, sent: Date.now(), note: "", files: [file] };
    const tag = sha(Buffer.from(JSON.stringify(plan)));
    const head = seal({ plan, start: 0 });
    const part = seal({ tag, file: file.id, msg, offset: 0, data: bytes.toString("base64") });
    return { head, part, msg };
  }
  const open = (env: mc.Envelope) => JSON.parse(mc.open(env, () => peer.box, pin).body.toString());
  return { os, link, send, offer, open, seal, who, peer, pin, hostBox, path: base + "/people/" + link };
}

async function staged(s: Side, path: string, bytes: Buffer, name = "Pick", note = "", mime = "image/png") {
  const input = { operation: randomUUID(), files: [{ name, mime, size: bytes.length }], note };
  const post = async (action: string, extra = {}) => (await s.api.post(path + "/album", { action, ...input, ...extra })).data;
  const ready = await post("begin");
  assert.equal(ready.status, "ready", ready.reason);
  const transfer = ready.slots[0].transfer;
  assert.equal((await post("part", { transfer, seq: 0, data: bytes.toString("base64") })).done, true);
  return { post, input, transfer };
}

test("a failed finish releases its slot and staged bytes even above the allowance", async t => {
  const { os, path } = await fakePair(t);
  const { post } = await staged(os, path, await png());
  await stop(os.srv);
  os.srv = await start(os.box, { ...os.env, BWOS_MESSAGES_QUOTA: "100000" });
  assert.equal((await post("finish")).reason, "storage");
  assert.deepEqual(pending(os), []);
  assert.deepEqual(artifacts(os), []);
  assert.equal((await post("result")).reason, "storage");
});

test("Apple names, caption marks, and canonical receipts", async t => {
  const { os, path } = await fakePair(t);
  const image = await png();
  const { post } = await staged(os, path, image, "  Screenshot  2026-12-14 at 7.49.11\u202fPM.png  ", "  Two\u00a0pictures\u202e\r\nToday ");
  const result = await post("finish");
  assert.equal(result.item.share.note, "Two pictures\nToday");
  const name = "Screenshot 2026-12-14 at 7.49.11 PM.png";
  assert.equal(result.item.share.title, name);
  assert.deepEqual(await post("result", { files: [{ size: image.length, mime: "image/png", name, extra: true }], note: result.item.share.note }), result);
});

for (const relay of [false, true]) test("saved media and receipts survive " + (relay ? "Local" : "removed and ended") + ", Forget deletes both copies", async t => {
  const { a, b, path, id } = await pair(t, relay);
  const image = await png();
  const { post } = await staged(a, path, image);
  const sent = await post("finish");
  await delivered(a, b, id, sent.item.id);
  await a.api.post(path + "/upload", { name: "One", mime: "image/png", size: image.length, data: image.toString("base64"), offset: 0 });
  const legacy = await until(async () => (await thread(b,id)).items.find((i: any) => i.share?.title === "One"), Boolean, "legacy delivery");
  const unfinished = await staged(a, path, image);
  if (relay) {
    assert.equal((await a.api.put(base + "/network", { mode: "local", presence: false, lastSeen: false })).status, 200);
  } else {
    await a.api.del(path);
    await until(() => person(b,id), p => p?.state === "ended", "ended");
  }
  for (const s of relay ? [a] : [a,b]) {
    for (const url of [legacy.id + "/media?offset=0", sent.item.id + "/album?file=" + sent.item.attachments[0].id]) {
      const r = await s.api.get(path + "/items/" + url);
      assert.equal(r.status, 200);
      assert.deepEqual(Buffer.from(r.data.data, "base64"), image);
    }
  }
  const stopped = { ...sent, item: { ...sent.item, undo: { state:"failed", reason:"destination" } } };
  assert.deepEqual(await post("result"), stopped);
  assert.deepEqual(await post("cancel"), stopped);
  assert.equal((await unfinished.post("cancel")).status, "cancelled");
  assert.deepEqual(pending(a), []);
  assert.equal(artifacts(a).length, 2);
  await a.api.del(path + "?forget=1");
  assert.deepEqual(artifacts(a), []);
  assert.equal((await post("result")).reason, "destination");
});


test("the direct album door rejects inactive links before proving the body", async t => {
  const os = await side("Dawn");
  t.after(() => stop(os.srv));
  const peer = standIn("Creek"), { link } = await linkedTo(os, peer, { accept: false });
  const door = () => call(os.box.base, "/albums", { link, sign: peer.sign }, { batch: [] });
  assert.equal((await door()).status, 401);
  await os.api.post(base + "/people/" + link + "/accept");
  await os.api.del(base + "/people/" + link);
  assert.equal((await door()).status, 401);
  await os.api.del(base + "/people/" + link + "?forget=1");
  assert.equal((await door()).status, 401);
});

test("an identity warning permits checking a saved answer and releasing an unfinished upload", async t => {
  const { os, link, path } = await fakePair(t);
  const image = await png();
  const { post } = await staged(os,path,image);
  const sent = await post("finish");
  const other = await staged(os,path,image);
  await stop(os.srv);
  const state = linksFile(os);
  state.links[0].mismatch = { sign: standIn("Else").sign.pub, name: "Else", at: Date.now() };
  writeFileSync(join(privateDir(os),"links.json"),JSON.stringify(state));
  os.srv = await start(os.box,os.env);
  assert.deepEqual(await post("result"),{...sent,item:{...sent.item,undo:{state:"failed",reason:"identity"}}});
  assert.equal((await other.post("cancel")).status,"cancelled");
  assert.equal(pending(os).length,1);
  const url = path + "/items/" + sent.item.id + "/album?file=" + sent.item.attachments[0].id;
  assert.equal((await os.api.get(url)).status,200);
  assert.equal((await os.api.get(url + "&preview=1")).status,409);
  assert.equal((await person(os,link)).mismatch.name,"Else");
});
test("rebuild the preview from the received original, ignoring even a corrupt sender preview", async t => {
  const { os, link, send, offer } = await fakePair(t);
  const image = await png();
  const { head, part } = offer(image, "YWJj");
  await send([head, part]);
  await until(() => pending(os).length, n => n === 0, "verification finished", 4000);
  const [row] = (await thread(os, link)).items;
  assert.equal(row.attachments[0].preview, true);
  const preview = readFileSync(join(privateDir(os), artifacts(os).find(n => n.startsWith("thumb-"))!));
  assert.deepEqual(preview, await sharp(image).jpeg({ quality: 60 }).toBuffer());
});

test("reject a false image even with a real preview, free the slot and send a signed failure once", async t => {
  const { os, link, send, offer, open } = await fakePair(t);
  const jpeg = await sharp(await png()).jpeg().toBuffer();
  const { head, part, msg } = offer(wave(400), jpeg.toString("base64"));
  await send([head, part]);
  await until(() => pending(os).length, n => n === 0, "verification finished", 4000);
  assert.equal((await thread(os, link)).items.length, 0);
  assert.deepEqual(artifacts(os), []);
  const failure = open((await send([])).data.batch[0]);
  assert.equal(failure.msg, msg);
  assert.equal(failure.failed, true);
  assert.equal((await send([])).data.batch.length, 0);
});

test("an incoming plan cannot reuse an outgoing id and a duplicate offer does not extend the idle clock", async t => {
  const { os, link, send, offer, path } = await fakePair(t);
  await os.api.post(path + "/text", { text: "Original" });
  const [{ id }] = (await thread(os, link)).items;
  const collision = offer(wave(100), "", id, "audio/wav");
  await send([collision.head, collision.part]);
  const other = offer(wave(120), "", undefined, "audio/wav");
  await send([other.head]);
  assert.equal((await thread(os, link)).items.length, 1);
  assert.deepEqual(pending(os).map((j: any) => j.msg), [other.msg]);
  const before = pending(os)[0].touched;
  await send([other.head]);
  assert.equal(pending(os)[0].touched, before);
});


test("new sets over the direct door count against the hour's allowance", async t => {
  const { os, link, send, offer } = await fakePair(t, { BWOS_MESSAGES_IN_HOURLY: "2" });
  for (let n = 0; n < 2; n++) {
    const set = offer(wave(100 + n), "", undefined, "audio/wav");
    assert.equal((await send([set.head, set.part])).status, 200);
  }
  await until(() => thread(os, link), p => p.items.length === 2, "both sets within the allowance");
  const over = offer(wave(300), "", undefined, "audio/wav");
  const refused = await send([over.head, over.part]);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.state, "busy");
  assert.equal((await thread(os, link)).items.length, 2);
  assert.ok(!waitingJobs(os).some(j => j.msg === over.msg));
});

test("HEIC containers travel with the set on a machine without HEVC, bad headers do not", async t => {
  // Deliberately only the container, to exercise the no-codec branch without requiring an encoder.
  if (sharp.format.heif.input.fileSuffix?.includes(".heic")) return t.skip("HEVC decoder installed");
  const { a,b,id,path } = await pair(t);
  const heic = Buffer.from("000000186674797068656963000000006d696631686569630000000c6d64617400000000","hex");
  const bad = await staged(a,path,wave(200),"bad.heic","","image/heic");
  assert.equal((await bad.post("finish")).reason,"file-type");
  const item = await upload(a,path,[heic,heic],"image/heic");
  const row = await delivered(a,b,id,item.id);
  for (const f of row.attachments) {
    assert.equal(f.preview,false);
    const url = path + "/items/" + row.id + "/album?file=" + f.id;
    assert.equal((await b.api.get(url + "&preview=1")).status,404);
    assert.deepEqual(Buffer.from((await b.api.get(url)).data.data,"base64"), heic);
  }
});

test("a restored sender without thumbnails still delivers and missing previews answer 404", async t => {
  const { a,b,id,path } = await pair(t);
  await stop(b.srv);
  const row = await upload(a,path,[await png()]);
  await stop(a.srv);
  for (const name of artifacts(a)) if (name.startsWith("thumb-")) unlinkSync(join(privateDir(a),name));
  a.srv = await start(a.box,a.env);
  const url = path + "/items/" + row.id + "/album?file=" + row.attachments[0].id + "&preview=1";
  const status = (await a.api.get(url)).status;
  b.srv = await start(b.box,b.env);
  await until(() => thread(b,id), p => p.items.length === 1, "restored delivery", 7000);
  assert.equal(status,404);
  assert.equal((await b.api.get(url)).status,200);
});

test("a signed verification failure stops delivery and keeps the sender's original", async t => {
  const { os, path, send, seal, open, link } = await fakePair(t);
  const sent = await upload(os,path,[wave(200)],"audio/wav");
  const { plan } = open((await send([])).data.batch[0]);
  const tag = sha(Buffer.from(JSON.stringify(plan)));
  await send([seal({ msg: sent.id, tag, next: 0, start: 0, complete: false, failed: true })]);
  assert.equal(pending(os).length,0);
  const [row] = (await thread(os,link)).items;
  assert.equal(row.out.state,"failed");
  assert.ok(row.out.why);
  assert.equal(artifacts(os).length,1);
});
test("relay upgrade re-advertises once without toggling a setting, then both send", async t => {
  const { a,b,path,id } = await pair(t,true,{},undefined,true);
  const one = await upload(a,path,[wave(1024)],"audio/wav");
  const two = await upload(b,path,[wave(1024)],"audio/wav");
  await Promise.all([delivered(a,b,id,one.id),delivered(b,a,id,two.id)]);
  const before = [a,b].map(s => linksFile(s).links[0].n);
  await sleep(1200);
  assert.deepEqual([a,b].map(s => linksFile(s).links[0].n), before);
});

test("two simultaneous relay transfers share a paced file budget and let texts pass", async t => {
  const traffic: number[][] = [];
  const { a,b,path,id } = await pair(t,true,{},undefined,false,traffic);
  const [one,two] = await Promise.all([a,b].map(s => upload(s,path,[wave(820000)],"audio/wav")));
  await until(() => traffic.every(times => times.length > 0), Boolean, "both uploading");
  await a.api.post(path + "/text", { text: "Ahead" });
  await until(() => thread(b,id), page => page.items.some((r:any) => r.text === "Ahead"), "text", 3500);
  assert.ok(pending(a).some((j:any) => j.stage === "send"));
  await Promise.all([delivered(a,b,id,one.id),delivered(b,a,id,two.id)]);
  assert.equal(traffic.length, 2);
  for (const times of traffic) {
    assert.ok(times.length >= 3);
    for (let i=1; i<times.length; i++) assert.ok(times[i] - times[i-1] >= 1800, "at most one file call per two seconds");
  }
});

test("a window nobody answers is offered again less and less often", async t => {
  const traffic: number[][] = [];
  const { a, b, path } = await pair(t, true, { BWOS_ALBUM_RETRY: "1000" }, undefined, false, traffic);
  await stop(a.srv); // their OS is away: the relay keeps the first copy, so nothing new is gained by sending it again
  await upload(b, path, [wave(256000)], "audio/wav");
  const offers = () => traffic.flat().sort((x, y) => x - y);
  await until(offers, times => times.length > 0, "the first offer");
  await sleep(13000);
  const times = offers();
  assert.ok(times.length >= 3, "it does try again: " + times.length);
  assert.ok(times.length <= 5, "the same window went out " + times.length + " times in 13 seconds");
  assert.ok(times.at(-1)! - times.at(-2)! >= 3500, "the wait between offers grows");
  assert.ok(pending(b).some((j: any) => j.stage === "send"), "the set is still waiting to go");
});

async function relayMailbox(t: TestContext, extra = {}) {
  const mail = createRelay(":memory:");
  const origin = "http://127.0.0.1:" + await listen(mail);
  t.after(() => { mail.closeAllConnections(); mail.close(); });
  const os = await side("Robin", { BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_POLL_MS: "500", ...extra });
  t.after(() => stop(os.srv));
  const counts = { wait: 0, sync: 0, ack: 0 };
  mail.prependListener("request", req => {
    if (req.url === "/v1/wait") counts.wait++;
    if (req.url !== "/v1/sync") return;
    counts.sync++;
    const body: Buffer[] = [];
    req.on("data", bytes => body.push(bytes));
    req.on("end", () => { counts.ack += JSON.parse(Buffer.concat(body).toString()).ack.length; });
  });
  const prefs = { mode: "public", presence: false, lastSeen: false };
  await os.api.put(base + "/network", { ...prefs, handle: "robin" });
  return { os, counts, connect: (name: string) => relayPeer(os, origin, name, prefs) };
}
async function relayPeer(os: Side, origin: string, name: string, prefs: object) {
  const peer = standIn(name);
  async function relay(op: string, p: unknown) {
    const path = "/v1/" + op, body = Buffer.from(JSON.stringify(p)), at = Date.now(), nonce = mc.newId();
    const sig = mc.signDoor(peer.sign, { method: "POST", path, at, nonce, body, link: peer.sign.pub });
    const r = await fetch(origin + path, { method: "POST", headers: { "x-sign": peer.sign.pub, "x-at": String(at),
      "x-nonce": nonce, "x-signature": sig }, body });
    assert.equal(r.status, 200);
    return await r.json() as any;
  }
  await relay("profile", { ...prefs, handle: name.toLowerCase(), card: peer.card, box: peer.boxKey });
  const [row] = (await os.api.post(base + "/search", { query: name.toLowerCase() })).data.people;
  const { id: link } = (await os.api.post(base + "/connect", row)).data;
  const sync = (send: mc.Envelope[]) => relay("sync", { send, box: peer.boxKey, active: false, ack: [], decisions: [{ id: link, state: "active" }] });
  const [contact] = (await sync([])).links;
  const to = { link, toFp: mc.fp(contact.card.sign), toBox: contact.box, n: 2 };
  await sync([sealFrom(peer,{ ...to, fields: { kind: "control", what: "receipts", on: true, albums: 1, undo: 1 } })]);
  await until(() => person(os,link), p => !!p?.albums, "capable");
  const seal = (fields: object) => sealFrom(peer,{ ...to, id: "album1_" + mc.newId(), fields: { kind: "album", ...fields } });
  const text = (text: string) => sealFrom(peer, { ...to, fields: { kind: "text", text } });
  const replies = async () => (await sync([])).mail.map((r: any) =>
    JSON.parse(mc.open(r.env, () => peer.box, contact.card.sign).body.toString()));
  return { link, sync, seal, text, replies, peer, to, pin:contact.card.sign };
}

test("the relay drains more than fourteen signed envelopes and trailing progress after a skipped plan", async t => {
  const { os, connect } = await relayMailbox(t);
  const { link, sync, seal, replies } = await connect("Cedar");
  const bytes = wave(1000);
  const file = { name: "Clip", mime: "audio/wav", size: bytes.length, id: mc.newId(), sha: sha(bytes), jpeg: "" };
  const plan = { msg: mc.newId(), sent: Date.now(), note: "", files: [file] };
  const tag = sha(Buffer.from(JSON.stringify(plan)));
  const head = () => seal({ plan, start: 0 });
  const batch = [...Array.from({ length: 15 }, head),
    seal({ tag, msg: plan.msg, file: file.id, offset: 0, data: bytes.toString("base64") })];
  assert.equal((await sync(batch)).sent.length, 16);
  await until(() => thread(os,link), p => p.items.length === 1, "oversized page processed", 5000);
  const sent = await upload(os,base + "/people/" + link,[bytes],"audio/wav");
  const outgoing = await until(async () => (await replies()).find((m: any) => m.plan), Boolean, "outgoing plan");
  await sync([head(), seal({ msg: sent.id, start: 0, next: bytes.length, complete: true, tag: sha(Buffer.from(JSON.stringify(outgoing.plan))) })]);
  await until(() => thread(os,link), p => p.items[1].out.state === "delivered", "trailing progress", 4000);
});

function signedClip(peer: Awaited<ReturnType<typeof relayPeer>>, size = 64000) {
  const bytes = wave(size);
  const file = { name: "Clip", mime: "audio/wav", size, id: mc.newId(), sha: sha(bytes) };
  const plan = { msg: mc.newId(), sent: Date.now(), note: "", files: [file] };
  const tag = sha(Buffer.from(JSON.stringify(plan)));
  const head = (start = 0) => peer.seal({ plan, start });
  const part = (offset: number) => peer.seal({ tag, msg: plan.msg, file: file.id, offset,
    data: bytes.subarray(offset, offset + 32000).toString("base64") });
  return { head, part, plan, tag };
}

test("100 orphaned relay parts and dead mail cannot hide another contact's text", async t => {
  const { os, counts, connect } = await relayMailbox(t);
  const cedar = await connect("Cedar"), elm = await connect("Elm");
  await stop(os.srv);
  const initial = counts.ack;
  const orphan = () => cedar.seal({ msg: mc.newId(), tag: "a".repeat(64), file: mc.newId(), offset: 0, data: "AQ==" });
  assert.equal((await cedar.sync(Array.from({ length: 100 }, orphan))).sent.length, 100);
  const bad = orphan();
  bad.ct = (bad.ct[0] === "A" ? "B" : "A") + bad.ct.slice(1);
  const dead = [bad, cedar.seal({ at: 1 }), cedar.seal({ v: 2 }), cedar.seal({ data: false }),
    cedar.seal({ plan: { msg: mc.newId(), sent: Date.now(), note: "", files: [] }, start: 0 })];
  await cedar.sync([...dead, ...Array.from({ length: 95 }, orphan)]);
  await elm.sync([elm.text("Made it")]);
  os.srv = await start(os.box, os.env);
  await until(async () => (await thread(os, elm.link)).items[0]?.text ?? "", v => v === "Made it", "other chat", 5000);
  await until(() => counts.ack - initial, n => n >= 201, "all dead rows acknowledged", 3000);
});

test("a full disk lets a relay plan go without holding the mail behind it, then takes a fresh offer", async t => {
  const { os, counts, connect } = await relayMailbox(t);
  const peer = await connect("Cedar");
  const { head, part, plan } = signedClip(peer);
  await until(() => counts.ack, n => n > 0, "control drained");
  await stop(os.srv);
  await peer.sync([head(), part(0), ...Array.from({ length: 98 }, () => peer.seal({ data: false }))]);
  await peer.sync([part(32000), peer.text("Later")]);
  os.srv = await start(os.box, { ...os.env, BWOS_ALBUM_FREE: "1", BWOS_MESSAGES_POLL_MS: "10000" });
  await until(() => thread(os, peer.link), p => p.items.some((i:any) => i.text === "Later"), "the text behind a refused set", 6000);
  assert.ok(!(await thread(os, peer.link)).items.some((i:any) => i.id === plan.msg));
  assert.deepEqual(waitingJobs(os), []);
  await os.api.post(base + "/pulse"); // submit any pending acks
  await sleep(1500);
  const before = { ...counts };
  await sleep(1200);
  assert.ok(counts.sync - before.sync <= 1, "no spin after a refusal: " + (counts.sync - before.sync));
  assert.equal((await peer.sync([])).mail.filter((r: any) => String(r.env?.id).startsWith("album1_")).length, 0, "nothing of the set is left on the relay");
  await stop(os.srv);
  os.srv = await start(os.box, os.env);
  await peer.sync([head(), part(0), part(32000)]);
  await until(() => thread(os, peer.link), p => p.items.some((i:any) => i.id === plan.msg), "the same set offered again once there is room", 6000);
});

test("two unfinished sets and a page of further offers from one contact cannot hold back another's mail", async t => {
  const { os, counts, connect } = await relayMailbox(t);
  const cedar = await connect("Cedar"), elm = await connect("Elm");
  const held = [signedClip(cedar), signedClip(cedar)];
  await cedar.sync(held.map(c => c.head()));
  await until(() => waitingJobs(os), j => j.filter(a => a.stage === "receive").length === 2, "both receive slots taken");
  const initial = counts.ack;
  assert.equal((await cedar.sync(Array.from({ length: 100 }, () => signedClip(cedar).head()))).sent.length, 100);
  await cedar.sync(Array.from({ length: 20 }, () => signedClip(cedar).head()));
  await elm.sync([elm.text("Made it")]);
  await until(async () => (await thread(os, elm.link)).items[0]?.text ?? "", v => v === "Made it", "the other contact's text", 6000);
  await until(() => counts.ack - initial, n => n >= 121, "every refused offer acknowledged", 4000);
  assert.equal(waitingJobs(os).filter(a => a.stage === "receive").length, 2);
  // The held sets still finish, and the next offer is taken.
  for (const c of held) await cedar.sync([c.head(), c.part(0), c.part(32000)]);
  await until(() => thread(os, cedar.link), p => held.every(c => p.items.some((i:any) => i.id === c.plan.msg)), "both held sets", 8000);
  const next = signedClip(cedar);
  await cedar.sync([next.head(), next.part(0), next.part(32000)]);
  await until(() => thread(os, cedar.link), p => p.items.some((i:any) => i.id === next.plan.msg), "a later offer", 8000);
});

test("a relay transfer keeps its committed prefix across a receiver restart", async t => {
  const { a,b,path,id } = await pair(t,true);
  const bytes = wave(940000);
  const item = await upload(a,path,[bytes],"audio/wav");
  await until(() => pending(a)[0]?.cursor, n => n === 384000, "first window");
  await stop(b.srv);
  assert.ok(pending(b)[0].cursor >= 384000 && pending(b)[0].cursor < bytes.length);
  b.srv = await start(b.box, b.env);
  const row = await delivered(a,b,id,item.id);
  const read = await b.api.get(path + "/items/" + item.id + "/album?file=" + row.attachments[0].id + "&offset=382000");
  assert.deepEqual(Buffer.from(read.data.data, "base64"), bytes.subarray(382000,478000));
});

test("a stuck text on another relay link leaves both album directions moving", async t => {
  const { os, connect } = await relayMailbox(t);
  const cedar = await connect("Cedar"), elm = await connect("Elm");
  await stop(os.srv);
  // The local relay cannot accept this queue entry for an unknown destination.
  const env = { ...elm.text("Waiting"), link: mc.newId() };
  const bytes = JSON.stringify(env).length;
  const out = { v: 1, next: 2, bytes, items: [{ seq: 1, env, msg: env.id, kind: "text", bytes }] };
  writeFileSync(join(privateDir(os), "out-" + elm.link + ".json"), JSON.stringify(out));
  os.srv = await start(os.box, os.env);
  const sent = await upload(os,base + "/people/" + cedar.link,[wave(1024)],"audio/wav");
  const incoming = signedClip(cedar);
  await cedar.sync([incoming.head(), incoming.part(0), incoming.part(32000)]);
  await until(async () => {
    const replies = await cedar.replies();
    return [replies.some((m:any) => m.plan?.msg === sent.id),
      replies.some((m:any) => m.msg === incoming.plan.msg && m.complete)];
  }, both => both.every(Boolean), "plan and signed completion", 6500);
  assert.ok(outFile(os,elm.link).items.some((o:any) => o.msg === env.id));
});

for (const final of [false,true]) test("relay page split preserves the plan start for " + (final ? "final verification" : "progress"), async t => {
  const { os, counts, connect } = await relayMailbox(t);
  const peer = await connect("Cedar");
  const clip = signedClip(peer, final ? 64000 : 96000);
  await until(() => counts.ack, n => n > 0, "control drained");
  await stop(os.srv);
  // Fill exactly one page through the first part. No new plan on page two.
  const padding = Array.from({ length: 98 }, () => peer.seal({ next: 0, msg: mc.newId() }));
  await peer.sync([...padding, clip.head(), clip.part(0)]);
  await peer.sync([clip.part(32000)]);
  os.srv = await start(os.box, os.env);
  const answer = await until(async () => (await peer.replies()).find((m:any) =>
    m.msg === clip.plan.msg && m.next === 64000) ?? null, Boolean, "second page answer", 6500);
  assert.equal(answer.complete, final);
  assert.equal(answer.start, 0);
});

for (const change of ["finish","verify","end","forget"]) test("journal recovery after a crash during album " + change, async t => {
  const { os, path, link, send, offer } = await fakePair(t);
  const image = await png();
  const incoming = offer(wave(300), "", undefined, "audio/wav");
  const { post } = await staged(os,path,image);
  if (change === "end" || change === "forget") {
    await post("finish");
    await staged(os,path,image);
  }
  await stop(os.srv);
  os.srv = await start(os.box,{ ...os.env, BWOS_MESSAGES_CRASH_AFTER: "1" });
  if (change === "finish") await post("finish").catch(() => null);
  else if (change === "verify") await send([incoming.head,incoming.part]).catch(() => null);
  else await os.api.del(path + (change === "forget" ? "?forget=1" : "")).catch(() => null);
  await until(() => os.srv.signalCode, s => s === "SIGKILL", "cut the journal", 5000);
  assert.ok(existsSync(join(privateDir(os),"journal.json")));
  os.srv = await start(os.box,os.env);
  if (change === "finish") {
    const recovered = await post("result");
    assert.equal(recovered.status,"accepted");
    assert.deepEqual(await post("finish"),recovered);
    assert.deepEqual(pending(os).map((j:any) => j.stage),["send"]);
    assert.equal(artifacts(os).length,2);
  } else if (change === "verify") {
    await send([incoming.head,incoming.part]);
    assert.deepEqual(pending(os).map((j:any) => j.stage),["upload"]);
    assert.equal(artifacts(os).length,2);
  } else {
    assert.equal(pending(os).length,0);
    await until(() => artifacts(os).length, n => n === (change === "end" ? 2 : 0), "release only unreferenced bytes", 4000);
    if (change === "forget") return;
    assert.equal((await thread(os,link)).items[0].out.state,"failed");
  }
  assert.equal((await thread(os,link)).items.length,1);
  assert.ok(!existsSync(join(privateDir(os),"journal.json")));
});

test("startup preserves archived files and live uploads, and explains expired or incomplete deliveries", async t => {
  const { os,path,link } = await fakePair(t,{ BWOS_MESSAGES_LIVE_MAX: "4" });
  const image = await png();
  await upload(os,path,[image]);
  for (let i=0;i<7;i++) await os.api.post(path + "/text",{ text: "Later " + i });
  assert.ok(artifacts(os).length === 2 && readdirSync(privateDir(os)).some(n => n.includes(".older-")));
  await stop(os.srv);
  const stored = join(privateDir(os),"albums.json");
  const jobs = pending(os);
  jobs[0].at -= 31*86400000;
  writeFileSync(stored,JSON.stringify(jobs));
  const stray = "blob-a41b10b5" + "0".repeat(24);
  writeFileSync(join(privateDir(os),stray),image);
  os.srv = await start(os.box,os.env);
  await until(() => pending(os).length,n => n===0,"expired delivery");
  const older = readdirSync(privateDir(os)).find(n => n.includes(".older-1."))!;
  const first = JSON.parse(readFileSync(join(privateDir(os),older),"utf8")).items[0];
  assert.match(first.out.why,/away too long/);
  assert.equal(artifacts(os).length,2);
  assert.ok(!artifacts(os).includes(stray));
  await upload(os,path,[image]);
  await staged(os,path,image);
  await stop(os.srv);
  const missing = pending(os).find((j:any) => j.stage === "send");
  unlinkSync(join(privateDir(os),"blob-" + missing.files[0].local));
  os.srv = await start(os.box,os.env);
  await until(() => pending(os).length,n => n === 1,"incomplete backup marked failed",4000);
  assert.equal(pending(os)[0].stage,"upload");
  const row = (await thread(os,link)).items.find((r:any) => r.id === missing.msg);
  assert.equal(row.out.state,"failed");
  assert.ok(row.out.why);
  assert.equal(artifacts(os).length,4);
});

test("a recovered receive with a short file ends cleanly instead of staying at its final offset", async t => {
  const { os, link, send, offer, open } = await fakePair(t);
  const image = await png();
  const { head } = offer(image);
  await send([head]);
  await stop(os.srv);
  const [job] = pending(os);
  job.cursor = job.files[0].offset = image.length;
  writeFileSync(join(privateDir(os),"blob-" + job.files[0].local),image.subarray(1));
  writeFileSync(join(privateDir(os),"albums.json"),JSON.stringify([job]));
  os.srv = await start(os.box,os.env);
  await send([head]);
  await until(() => pending(os).length, n => n === 0, "short file removed");
  assert.equal((await thread(os,link)).items.length,0);
  assert.equal(artifacts(os).length,0);
  assert.equal(open((await send([])).data.batch[0]).failed,true);
});

test("a preview lost while running gives a plain missing response and keeps the original", async t => {
  const { os,path } = await fakePair(t);
  const image = await png();
  const row = await upload(os,path,[image]);
  const url = path + "/items/" + row.id + "/album?file=" + row.attachments[0].id;
  unlinkSync(join(privateDir(os),artifacts(os).find(n => n.startsWith("thumb-"))!));
  assert.equal((await os.api.get(url + "&preview=1")).status,404);
  assert.equal((await os.api.get(url)).status,200);
});

for (const relay of [false, true]) test("Undo removes a verified set, both private caches and future ranges " + (relay ? "through relay" : "direct"), async t => {
  const { a, b, id, path } = await pair(t, relay);
  for (const s of [a,b]) await until(() => person(s,id), p => p.undo, "signed take-back support");
  const { post } = await staged(a, path, await png(), "Cloud", "Retire this caption");
  const { item } = await post("finish");
  await delivered(a,b,id,item.id);
  const url = path + "/items/" + item.id;
  const range = url + "/album?file=" + item.attachments[0].id;
  for (const s of [a,b]) {
    assert.equal((await s.api.get(range + "&length=2")).data.offset, 2);
    assert.equal(artifacts(s).length, 2);
  }
  const result = await a.api.post(url + "/undo", { operation: randomUUID() });
  assert.equal(result.data.status, "accepted");
  for (const s of [a,b]) {
    await until(() => thread(s,id), p => p.items[0]?.undo?.state === "taken-back", "OS applied");
    assert.deepEqual(artifacts(s), []);
    assert.deepEqual(pending(s), []);
    assert.equal((await s.api.get(range + "&offset=2")).status, 404);
    assert.equal((await s.api.get(range + "&preview=1")).status, 404);
    for (const name of readdirSync(privateDir(s))) assert.ok(!readFileSync(join(privateDir(s), name)).includes("Retire this caption"));
  }
  assert.equal((await post("result")).item.undo.state, "taken-back");
});

test("Undo in the middle of a signed file window discards partial bytes and ignores a late window", async t => {
  const { a, b, id, path } = await pair(t, false, { BWOS_ALBUM_DELAY: "800" });
  const sent = await upload(b, path, [wave(3400000)], "audio/wav");
  await until(() => existsSync(join(privateDir(a), "albums.json")) && pending(a).some((j: any) => j.cursor), Boolean, "partial window");
  assert.equal((await b.api.post(path + "/items/" + sent.id + "/undo", { operation: randomUUID() })).data.status, "accepted");
  await until(() => thread(b,id), p => p.items[0]?.undo?.state === "taken-back", "applied");
  await sleep(1000);
  for (const s of [a,b]) {
    assert.deepEqual(pending(s), []);
    assert.deepEqual(artifacts(s), []);
    assert.equal((await thread(s,id)).items[0].undo.state, "taken-back");
  }
});

test("Undo cleans an old album receipt even when both operations share one bucket", async t => {
  const { a, b, id, path } = await pair(t, false);
  await until(() => person(a,id), p => p.undo, "signed take-back support");
  const { post } = await staged(a, path, await png(), "Cloud", "Legacy caption");
  const result = await post("finish");
  await delivered(a,b,id,result.item.id);
  await stop(a.srv);
  const bookPath = join(privateDir(a),"thread-"+id+".json");
  const book = JSON.parse(readFileSync(bookPath,"utf8"));
  const row = book.items.find((i:any) => i.id === result.item.id);
  const bucket = row.operation.key.slice(0,2);
  const file = join(privateDir(a),"sends-"+id+"-"+bucket+".json");
  const saved = JSON.parse(readFileSync(file,"utf8"));
  saved.entries[row.operation.key].result = result;
  delete row.operation;
  writeFileSync(bookPath, JSON.stringify(book));
  writeFileSync(file, JSON.stringify(saved));
  let operation = randomUUID();
  while (!createHash("sha256").update(JSON.stringify(["undo","owner:owner",operation])).digest("hex").startsWith(bucket))
    operation = randomUUID();
  a.srv = await start(a.box,a.env);
  const url = path + "/items/" + result.item.id + "/undo";
  assert.equal((await a.api.post(url,{operation})).data.status, "accepted");
  assert.equal(readFileSync(file,"utf8").includes("Legacy caption"), false);
  assert.equal((await post("result")).item.removed, true);
  const receipt = (await a.api.post(url,{operation,lookup:true})).data;
  assert.equal(receipt.status,"accepted");
  await until(()=>thread(a,id),p=>p.items[0].undo.state==="taken-back","confirmed");
  await stop(a.srv);
  const removed = JSON.parse(readFileSync(bookPath,"utf8"));
  delete removed.items[0].undo.applied; // restore the interval between local acceptance and confirmation
  writeFileSync(bookPath,JSON.stringify(removed));
  a.srv = await start(a.box,a.env);
  assert.deepEqual((await a.api.post(url,{operation,lookup:true})).data,receipt);
  assert.equal((await post("result")).item.undo.state,"taken-back");
});

test("N1 Undo credits released originals at quota", async t => {
  const {os,path,link,who} = await fakePair(t);
  await call(os.box.base,"/inbox",who,{albums:1,undo:1});
  const row = await upload(os,path,[wave(80000)],"audio/wav");
  await stop(os.srv);
  const used = readdirSync(privateDir(os)).reduce((n,f)=>n+statSync(join(privateDir(os),f)).size,0);
  os.srv = await start(os.box,{...os.env,BWOS_MESSAGES_QUOTA:String(used)});
  assert.equal((await os.api.post(path+"/items/"+row.id+"/undo",{operation:randomUUID()})).data.status,"accepted");
  assert.deepEqual(artifacts(os),[]);
  assert.equal((await thread(os,link)).items[0].removed,true);
});

test("N3 album acceptance carries the current offer", async t => {
  const {os,path} = await fakePair(t);
  const {post} = await staged(os,path,await png());
  for (const action of ["finish","result"]) assert.equal((await post(action)).item.undo?.state,"available");
});

test("N5 Undo drops a pending progress answer for that album", async t => {
  const {os,link,who,send,offer,peer,pin,hostBox} = await fakePair(t);
  const {head,part,msg} = offer(await png());
  await send([head,part]);
  const row = (await until(()=>thread(os,link),p=>!!p.items.length,"verified")).items[0];
  const waiting = async () => (await call(os.box.base,"/inbox",who,{albums:1,undo:1})).data.filesWaiting;
  assert.equal(await waiting(),true);
  const env = sealFrom(peer,{link,toFp:mc.fp(pin),toBox:hostBox,n:4,fields:{
    kind:"control",what:"undo",original:"album",msg,sent:row.at,issued:row.at,request:mc.newId()
  }});
  assert.equal((await call(os.box.base,"/send",who,{envs:[env]})).data.results[0].ok,true);
  assert.equal(await waiting(),false);
});

// The relay hands every contact's mail to this OS through one shared page. Mail
// left there for one busy link would hide everyone else's behind it.
test("a busy relay contact's mail is taken in order and never holds back another's", async t => {
  const {os,connect} = await relayMailbox(t,{BWOS_MESSAGES_IN_HOURLY:"2"});
  const a = await connect("Cedar"), b = await connect("Elm");
  await a.sync([a.text("First"),a.text("Second"),a.text("Third")]);
  await b.sync([b.text("Other")]);
  await until(()=>thread(os,b.link),p=>p.items.length===1,"other contact");
  const page = await until(()=>thread(os,a.link),p=>p.items.length===3,"every message without a restart",4500);
  assert.deepEqual(page.items.map((r:any)=>r.text),["First","Second","Third"]);
});

for (const cap of ["count","bytes"]) test("M1 full "+cap+" reserve defers both directions without blocking relay mail", async t => {
  const {os,connect} = await relayMailbox(t,undoProbe);
  const a = await connect("Cedar"), b = await connect("Elm");
  const path = base+"/people/"+a.link;
  const send = async () => (await os.api.post(path+"/text",{text:"Mist"})).data.item.id;
  const first = await send(), second = await send();
  const undo = async (id:string,operation=randomUUID()) => (await os.api.post(path+"/items/"+id+"/undo",{operation})).data;
  assert.equal((await undo(first)).status,"accepted");
  await until(()=>outFile(os,a.link).items.length,n=>n===0,"first handoff");
  await stop(os.srv);
  const file = join(privateDir(os),"out-"+a.link+".json"), out = outFile(os,a.link);
  const count = cap==="count" ? 130 : 1, bytes = cap==="count" ? 500 : 262144+1000;
  for (let n=0;n<count;n++) out.items.push({seq:out.next++,msg:mc.newId(),kind:"control",bytes,fields:{what:"receipts",on:true}});
  out.bytes = bytes*count;
  writeFileSync(file,JSON.stringify(out));
  const env = cap==="count" ? {BWOS_MESSAGES_QUEUE_MAX:"2"} : {BWOS_MESSAGES_QUEUE_BYTES:"1000"};
  const sent = Date.now(), msg = mc.newId();
  await a.sync([sealFrom(a.peer,{...a.to,fields:{kind:"control",what:"undo",msg,original:"text",sent,issued:sent,request:mc.newId()}})]);
  await b.sync([b.text("Still arrives")]);
  os.srv = await start(os.box,{...os.env,...env});
  const operation = randomUUID();
  assert.equal((await undo(second,operation)).reason,"queue");
  await sweepAt(os,Date.now()+65000);
  await until(()=>thread(os,b.link),p=>p.items.length===1,"other mail during congestion",4500);
  assert.ok((await thread(os,a.link)).items.find((r:any)=>r.id===msg)?.removed);
  assert.equal(outFile(os,a.link).items.length,count);
  assert.ok(linksFile(os).links.find((l:any)=>l.id===a.link).pendingUndo[first]);
  await stop(os.srv);
  writeFileSync(file,JSON.stringify({...out,items:[],bytes:0}));
  os.srv = await start(os.box,os.env);
  await sweepAt(os,Date.now()+70000);
  await until(async()=> (await a.replies()).some((m:any)=>m.what==="applied" && m.msg===msg),Boolean,"deferred answer");
  assert.equal((await undo(second,operation)).reason,"queue");
  assert.equal((await undo(second)).status,"accepted");
});

test("M2 offline recipient has one envelope per box and retry waits double without visible churn",async t=>{
  const {os,connect} = await relayMailbox(t,undoProbe);
  const a = await connect("Cedar"), path = base+"/people/"+a.link;
  const row = (await os.api.post(path+"/text",{text:"Rain"})).data.item;
  await os.api.post(path+"/items/"+row.id+"/undo",{operation:randomUUID()});
  const drained = () => until(()=>outFile(os,a.link).items.length,n=>n===0,"relay handoff");
  await drained();
  // the emptied outbox is on disk a moment before the server says so: its answer to anything means it has, so the probe
  // starts clean
  await thread(os,a.link);
  const start = Date.now(), file = join(privateDir(os),"out-"+a.link+".json");
  const probe = join(os.data,"probe");
  writeFileSync(probe,"");
  const waiting = async () => assert.equal((await thread(os,a.link)).items[0].undo.state,"waiting");
  const retry = async (minutes:number, expected:boolean) => {
    const before = statSync(file).mtimeMs;
    await sweepAt(os,start+minutes*60000);
    await waiting();
    await drained();
    assert.equal(statSync(file).mtimeMs!==before,expected,"minute "+minutes);
  };
  await retry(1,true);
  assert.equal((await a.replies()).filter((m:any)=>m.what==="undo").length,1);
  await retry(2,false);
  await retry(3,true);
  await retry(6,false);
  await retry(7,true);
  for (const minute of [15,31,63,127,255,511]) await retry(minute,true);
  await retry(870,false);
  await retry(871,true); // capped at six hours

  assert.equal(readFileSync(probe,"utf8").includes("c"),false);
  await a.sync([a.text("Back")]);
  await until(()=>thread(os,a.link),p=>p.items.length===2,"heard from peer");
  await retry(872,true);
  await retry(873,true);
  const box = mc.boxPair();
  a.peer.boxKey = mc.signBox(a.peer.sign,{id:mc.newId(12),pub:box.pub,createdAt:Date.now()});
  await a.sync([]);
  await until(()=>linksFile(os).links[0].boxes.at(-1).id===a.peer.boxKey.id,Boolean,"new box");
  await retry(874,true);
  await retry(875,true);
  const mail = (await a.sync([])).mail.map((r:any)=>r.env);
  const controls = mail.filter((env:any)=>JSON.parse(mc.open(env,()=>env.box===a.peer.boxKey.id?box:a.peer.box,
    a.pin).body.toString()).what==="undo");
  assert.equal(controls.length,2);
  assert.equal(new Set(controls.map((e:any)=>e.box)).size,2);
});

test("M2 a disconnected relay waits before the initial handoff",async t=>{
  const {os,connect} = await relayMailbox(t);
  const a = await connect("Elm"), path = base+"/people/"+a.link;
  const row = (await os.api.post(path+"/text",{text:"Sky"})).data.item;
  await stop(os.srv);
  os.srv = await start(os.box,{...os.env,BWOS_MESSAGES_RELAY:"http://127.0.0.1:9"});
  const result = (await os.api.post(path+"/items/"+row.id+"/undo",{operation:randomUUID()})).data;
  assert.equal(result.item.undo.state,"waiting");
  assert.equal((await thread(os,a.link)).items[0].undo.state,"waiting");
});
