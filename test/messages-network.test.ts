import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRelay } from "../server/message-relay.ts";
import { listen, overview, person, side, thread, until, item, sleep } from "./messages-kit.ts";
import { stop } from "./helpers.ts";
import * as mc from "../server/messages-crypto.ts";

const base = "/os/api/messages";
const prefs = (handle: string, mode = "public", presence = false, lastSeen = false) => ({ handle, mode, presence, lastSeen });
test("signed requests, unique names, private lookup, explicit consent, sealed offline delivery, receipt and presence privacy, attachment and block", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "message-relay-"));
  const relay = createRelay(join(dir, "mail.db"));
  const origin = "http://127.0.0.1:" + (await listen(relay));
  t.after(() => {
    relay.closeAllConnections();
    relay.close();
  });
  const env = { BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_POLL_MS: "500" };
  const a = await side("Riley", env);
  t.after(() => stop(a.srv));
  const b = await side("Avery", env);
  t.after(() => stop(b.srv));
  assert.equal((await overview(a)).network.mode, "local");
  assert.equal((await a.api.post(base + "/search", { query: "av" })).status, 409);
  assert.equal((await a.api.put(base + "/network", prefs("RILEY"))).data.handle, "riley");
  assert.equal((await b.api.put(base + "/network", prefs("riley"))).status, 409);
  assert.equal((await b.api.put(base + "/network", prefs("avery", "private"))).status, 200);
  const search = async () => (await a.api.post(base + "/search", { query: "@AV" })).data.people;
  assert.deepEqual(await search(), []);
  assert.equal((await b.api.put(base + "/network", prefs("avery", "public", true, true))).status, 200);
  const [peer] = await search();
  assert.equal(peer.name, "Avery");
  const connect = await a.api.post(base + "/connect", peer);
  assert.equal(connect.status, 200);
  const id = connect.data.id,
    p = base + "/people/" + id;
  await until(
    () => person(b, id),
    (l) => l?.state === "asked",
    "incoming request",
  );
  assert.equal((await a.api.post(p + "/text", { text: "early" })).status, 409);
  assert.equal((await b.api.post(p + "/accept")).status, 200);
  await until(
    () => person(a, id),
    (l) => l?.state === "active",
    "accepted request",
  );
  await b.api.post(base + "/pulse");
  await until(
    () => person(a, id),
    (l) => l?.online && l.lastSeen > 0,
    "presence",
  );
  assert.equal((await b.api.put(base + "/network", prefs("avery", "private"))).status, 200);
  await until(
    () => person(a, id),
    (l) => l.online === undefined && l.lastSeen === undefined,
    "no hidden activity shown",
  );
  assert.deepEqual(await search(), []);
  await b.api.put(base + "/settings", { receipts: false });
  const secret = "seventeen apricot balloons";
  await stop(b.srv);
  const sent = (await a.api.post(p + "/text", { text: secret })).data.item;
  await until(
    () => item(a, id, sent.id),
    (m) => m.out.state === "sent",
    "relay accepted",
  );
  for (const file of readdirSync(dir))
    assert.ok(!readFileSync(join(dir, file)).includes(secret), "no plaintext in relay database");
  const { start } = await import("./helpers.ts");
  b.srv = await start(b.box, b.env);
  await until(
    () => person(b, id),
    (l) => l.unread === 1,
    "offline message after restart",
  );
  const got = (await thread(b, id)).items[0];
  assert.equal(got.text, secret);
  await b.api.post(p + "/read", { upTo: got.seq });
  await until(
    () => item(a, id, sent.id),
    (m) => m.out.deliveredAt > 0,
    "delivery receipt",
  );
  await sleep(650);
  assert.equal((await item(a, id, sent.id)).out.readAt, undefined);
  const original = randomBytes(205001);
  let upload: string | undefined,
    fileId = "";
  for (let offset = 0; offset < original.length; offset += 96000) {
    const reply = await a.api.post(p + "/upload", {
      offset,
      upload,
      data: original.subarray(offset, offset + 96000).toString("base64"),
      name: "Night Drive.mp3",
      note: "Listen here",
      size: original.length,
      mime: "audio/mpeg",
    });
    assert.equal(reply.status, 200, reply.data.error);
    upload = reply.data.upload;
    fileId = reply.data.id;
  }
  const file = await until(
    () => item(b, id, fileId),
    (m) => m?.share?.kind === "file",
    "media card",
  );
  assert.equal(file.share.note, "Listen here");
  const parts: Buffer[] = [];
  for (let offset = 0; offset < original.length;) {
    const reply = await b.api.get(p + "/items/" + fileId + "/media?offset=" + offset);
    assert.equal(reply.status, 200);
    parts.push(Buffer.from(reply.data.data, "base64"));
    offset = reply.data.offset;
  }
  assert.ok(original.equals(Buffer.concat(parts)));
  await b.api.put(base + "/settings", { receipts: true });
  await b.api.post(p + "/read", { upTo: file.seq });
  await until(
    () => item(a, id, fileId),
    (m) => m.out.readAt > 0,
    "opted-in read receipt",
  );
  await b.api.del(p);
  await until(
    () => person(a, id),
    (l) => l.state === "ended",
    "removed contact",
  );
  assert.equal((await a.api.post(p + "/text", { text: "late" })).status, 409);
});
test("a directory request is bound to its path, time and body and may be used only once", async (t) => {
  const relay = createRelay(":memory:"),
    origin = "http://127.0.0.1:" + (await listen(relay));
  t.after(() => {
    relay.closeAllConnections();
    relay.close();
  });
  const sign = mc.signPair(),
    path = "/v1/profile",
    at = Date.now(),
    nonce = mc.newId();
  const body = Buffer.from(
    JSON.stringify({
      ...prefs("sample"),
      card: mc.makeCard(sign, "Sample"),
      box: mc.signBox(sign, { id: mc.newId(), createdAt: at, pub: mc.boxPair().pub }),
    }),
  );
  const sig = mc.signDoor(sign, { method: "POST", path, at, nonce, body, link: sign.pub });
  const request = async (data: Buffer) =>
    (
      await fetch(origin + path, {
        method: "POST",
        body: data,
        headers: { "x-sign": sign.pub, "x-signature": sig, "x-at": String(at), "x-nonce": nonce },
      })
    ).status;
  assert.equal(await request(Buffer.from("{}")), 401);
  assert.equal(await request(body), 200);
  assert.equal(await request(body), 409);
});

test("first-run online setup is explicit. Rerunning setup leaves the account private", async (t) => {
  const relay = createRelay(":memory:", Date.now, { abuseContact: "help@example.org" });
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + (await listen(relay)) };
  t.after(() => {
    relay.closeAllConnections();
    relay.close();
  });
  const newcomer = await side("Lee", env, (c) => {
    c.onboarding = { auto: true };
    c.features.messages = false;
  });
  t.after(() => stop(newcomer.srv));
  const setup = "/os/api/onboarding";
  assert.equal((await newcomer.api.get(setup)).data.pending, true);
  const response = await newcomer.api.post(setup + "/complete", {
    role: "personal",
    blocks: [],
    messaging: { mode: "private", handle: "lee" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await overview(newcomer)).network, {
    handle: "lee",
    blocks: 1, safety: 1, coverOffensive: true, abuseContact: "help@example.org",
    editable: true, offlineSearch: false,
    photos: true,
    mode: "private",
    presence: false,
    lastSeen: false,
    connected: true,
  });
  await newcomer.api.post(setup + "/complete", { role: "personal", blocks: [], messaging: { mode: "public", handle: "lee" } });
  assert.equal((await overview(newcomer)).network.mode, "private");
});

test("profile pictures are opt-in, searchable only when public, and removed from active conversations", async t => {
  const { default: sharp } = await import("sharp");
  const picture = async (background: string) => "data:image/jpeg;base64," +
    (await sharp({ create: { width: 120, height: 150, channels: 3, background } }).withMetadata().jpeg().toBuffer()).toString("base64");
  const relay = createRelay(":memory:");
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + (await listen(relay)), BWOS_MESSAGES_POLL_MS: "500" };
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const a = await side("Riley", env);
  t.after(() => stop(a.srv));
  const b = await side("Avery", env);
  t.after(() => stop(b.srv));
  const path = base + "/network";
  const alice = { ...prefs("riley", "private"), photo: await picture("red") };
  const bob = { ...prefs("avery"), photo: await picture("green") };
  const mine = (await a.api.put(path, alice)).data.photo;
  const theirs = (await b.api.put(path, bob)).data.photo;
  assert.ok(mc.profilePhoto(mine) && mc.profilePhoto(theirs));
  assert.notEqual(theirs, bob.photo);
  const meta = await sharp(Buffer.from(theirs.split(",")[1], "base64")).metadata();
  assert.deepEqual([meta.width, meta.height, meta.exif], [96, 96, undefined]);
  const search = async () => (await a.api.post(base + "/search", { query: "av" })).data.people;
  const [match] = await search();
  assert.equal(match.photo, theirs);
  assert.deepEqual((await b.api.post(base + "/search", { query: "ri" })).data.people, []);
  const { id } = (await a.api.post(base + "/connect", match)).data;
  await until(() => person(b, id), p => p?.state === "asked", "request");
  assert.equal((await person(b, id)).photo, undefined);
  assert.equal((await b.api.post(base + "/people/" + id + "/accept")).status, 200);
  await until(() => person(b, id), p => p?.photo === mine, "photo after acceptance");
  assert.equal((await b.api.put(path, prefs("avery", "private"))).data.photo, theirs, "older clients keep the picture");
  assert.deepEqual(await search(), []);
  await until(() => person(a, id), p => p?.photo === theirs, "private contact photo");
  for (const photo of ["https://example.test/avatar.jpg", "data:image/jpeg;base64,/9j/aGVsbG8=", "data:image/svg+xml,<svg/>"]) {
    assert.equal((await b.api.put(path, { ...prefs("avery", "private"), photo })).status, 400);
  }
  assert.equal((await overview(b)).network.photo, theirs);
  const replaced = (await b.api.put(path, { ...prefs("avery"), photo: await picture("blue") })).data.photo;
  assert.notEqual(replaced, theirs);
  await until(() => person(a, id), p => p?.photo === replaced, "changed photo");
  assert.equal((await b.api.put(path, { ...prefs("avery"), photo: null })).status, 200);
  await until(() => person(a, id), p => p?.state === "active" && !p.photo, "removed photo");
  assert.equal((await search())[0].photo, undefined);
  await a.api.put(path, prefs("riley", "local"));
  await until(() => person(b, id), p => p?.state === "active" && !p.photo, "local profile photo hidden");
});

test("renaming preserves delivery, identity, private nicknames and offline discovery", async t => {
  let offset = 0;
  const relay = createRelay(":memory:", () => Date.now() + offset);
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + (await listen(relay)), BWOS_MESSAGES_POLL_MS: "500" };
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const a = await side("River", env);
  t.after(() => stop(a.srv));
  const b = await side("June", env);
  t.after(() => stop(b.srv));
  const save = (handle: string, displayName: string, previousHandle?: string) =>
    b.api.put(base + "/network", { ...prefs(handle), displayName, previousHandle, offlineSearch: true });
  const find = async (query: string) => (await a.api.post(base + "/search", { query })).data.people;
  assert.equal((await a.api.put(base + "/network", prefs("river"))).status, 200);
  assert.equal((await save("jules", "Zoë Park")).status, 200);
  const [first] = await find("OË Pa");
  assert.equal(first.handle, "jules");
  const { id } = (await a.api.post(base + "/connect", first)).data;
  const path = base + "/people/" + id;
  await until(() => person(b, id), p => p?.state === "asked", "request");
  await b.api.post(path + "/accept");
  await until(() => person(a, id), p => p?.state === "active", "accept");
  assert.equal((await a.api.put(path + "/nickname", { nickname: "My teammate" })).status, 200);
  assert.equal((await save("river", "Taken", "jules")).status, 409);
  assert.equal((await save("new_june", "June Lee", "jules")).status, 200);
  assert.equal((await save("stale", "June", "jules")).status, 409);
  assert.equal((await a.api.put(base + "/network", { ...prefs("jules"), previousHandle: "river" })).status, 409);
  await until(() => person(a, id), p => p?.name === "My teammate" && p.profileName === "June Lee" && p.handle === "new_june", "same link after rename");
  assert.deepEqual(await find("jules"), []);
  assert.deepEqual(await find("teammate"), []);
  const [renamed] = await find("June Lee");
  assert.equal(renamed.identity, first.identity);
  assert.equal(renamed.contactId, id);
  assert.equal((await a.api.post(base + "/connect", first)).status, 409);
  const sent = (await a.api.post(path + "/text", { text: "After rename" })).data.item;
  await until(() => item(b, id, sent.id), m => m?.text === "After rename", "same thread");
  assert.equal((await person(b, id)).name, "River");
  assert.equal((await a.api.put(path + "/nickname", { nickname: "" })).status, 200);
  assert.equal((await person(a, id)).name, "June Lee");
  await stop(b.srv);
  offset = 95000;
  assert.equal((await find("lee"))[0].contactId, id);
  offset = 0;
  const { start } = await import("./helpers.ts");
  b.srv = await start(b.box, b.env);
  assert.equal((await b.api.put(base + "/network", prefs("new_june", "private"))).status, 200);
  assert.deepEqual(await find("lee"), []);
});

test("only opted-in profiles take offline requests and turning search off clears them", async t => {
  let offset = 0;
  const relay = createRelay(":memory:", () => Date.now() + offset);
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + (await listen(relay)), BWOS_MESSAGES_POLL_MS: "500" };
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const a = await side("Morgan", env);
  const b = await side("Lee West", env);
  t.after(() => stop(a.srv));
  t.after(() => stop(b.srv));
  const path = base + "/network";
  const lookup = async () => (await a.api.post(base + "/search", { query: "West" })).data.people;
  await a.api.put(path, prefs("morgan", "private"));
  await b.api.put(path, prefs("coast"));
  const { start } = await import("./helpers.ts");
  await stop(b.srv);
  offset = 96000;
  assert.deepEqual(await lookup(), [], "legacy listing still expires");
  offset = 0;
  b.srv = await start(b.box, b.env);
  await b.api.put(path, { ...prefs("coast"), offlineSearch: true });
  await stop(b.srv);
  offset = 96000;
  const [match] = await lookup();
  assert.equal(match.handle, "coast");
  const request = await a.api.post(base + "/connect", match);
  assert.equal(request.status, 200);
  offset = 0;
  b.srv = await start(b.box, b.env);
  await until(() => person(b, request.data.id), p => p?.state === "asked", "request after reconnect");
  await b.api.put(path, prefs("coast", "private"));
  assert.deepEqual(await lookup(), []);
  assert.equal((await a.api.post(base + "/connect", match)).status, 409);
});
