import assert from "node:assert/strict";
import { readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { start, stop } from "./helpers.ts";
import { test, type TestContext } from "node:test";
import { createRelay } from "../server/message-relay.ts";
import * as mc from "../server/messages-crypto.ts";
import { listen, person, sealFrom, side, sleep, standIn, until, type StandIn } from "./messages-kit.ts";

async function fixture(t: TestContext) {
  const server = createRelay(":memory:");
  const waitsRead = new Set<string>();
  server.prependListener("request", req => {
    const nonce = req.headers["x-nonce"];
    if (req.url === "/v1/wait" && typeof nonce === "string")
      req.once("end", () => { setImmediate(() => waitsRead.add(nonce)); });
  });
  const waited = (nonce: string) => until(() => waitsRead.has(nonce), Boolean, "the relay to handle the signed wait");
  const origin = "http://127.0.0.1:" + await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const profile = (peer: StandIn, mode = "public") => ({
    handle: peer.name.toLowerCase(), mode, presence: false, lastSeen: false, card: peer.card, box: peer.boxKey,
  });
  const sync = (peer: StandIn, extra = {}) => ({ decisions: [], ack: [], send: [], box: peer.boxKey, active: false, ...extra });
  const signed = (peer: StandIn, path: string, input: unknown, nonce = mc.newId()) => {
    const body = Buffer.from(JSON.stringify(input)), at = Date.now();
    const sig = mc.signDoor(peer.sign, { method: "POST", path, at, nonce, body, link: peer.sign.pub });
    return { body, headers: { "x-sign": peer.sign.pub, "x-signature": sig, "x-at": String(at), "x-nonce": nonce } };
  };
  const request = async (peer: StandIn, path: string, input: unknown, signal?: AbortSignal, nonce?: string) => {
    const response = await fetch(origin + path, { method: "POST", ...signed(peer, path, input, nonce), signal });
    return { status: response.status, data: await response.json() };
  };
  async function enroll(...peers: StandIn[]) {
    for (const peer of peers) assert.equal((await request(peer, "/v1/profile", profile(peer))).status, 200);
  }
  return { server, origin, request, profile, sync, signed, enroll, waited };
}

test("relay wake is signed, scoped to the waiting member, and emitted only after a new envelope commits", async t => {
  const { origin, request, sync, signed, enroll, waited } = await fixture(t);
  const sender = standIn("Cove"), receiver = standIn("Fawn"), other = standIn("Gale");
  await enroll(sender, receiver, other);
  const unregistered = standIn("Hill");
  assert.equal((await request(unregistered, "/v1/wait", { after: 0 })).status, 403);
  assert.equal((await request(receiver, "/v1/wait", { after: 0 })).status, 403, "enrollment alone cannot hold a slot");
  const tampered = signed(receiver, "/v1/wait", { after: 0 });
  const bad = await fetch(origin + "/v1/wait", { method: "POST", ...tampered, body: JSON.stringify({ after: 1 }) });
  assert.equal(bad.status, 401);
  await bad.body?.cancel();
  assert.equal((await request(receiver, "/v1/wait", { after: 0, unrelated: true })).status, 400);

  const link = (await request(sender, "/v1/connect", { handle: "fawn", identity: receiver.sign.pub })).data.id;
  assert.equal((await request(receiver, "/v1/wait", { after: 0 })).status, 403, "an unanswered pair cannot hold a slot");
  const otherLink = (await request(sender, "/v1/connect", { handle: "gale", identity: other.sign.pub })).data.id;
  assert.equal((await request(other, "/v1/sync", sync(other, { decisions: [{ id: otherLink, state: "active" }] }))).status, 200);
  const old = (await request(receiver, "/v1/sync", sync(receiver, { decisions: [{ id: link, state: "active" }] }))).data;
  assert.equal(old.wake, undefined, "a legacy sync has the old reply shape");
  assert.equal((await request(receiver, "/v1/sync", sync(receiver, { wake: true }))).data.wake, true);

  const nonce = mc.newId();
  const ready = request(receiver, "/v1/wait", { after: 0 }, undefined, nonce);
  const abort = new AbortController();
  t.after(() => abort.abort());
  let otherWoke = false;
  const otherNonce = mc.newId();
  const different = request(other, "/v1/wait", { after: 0 }, abort.signal, otherNonce).then(() => { otherWoke = true; }, () => {});
  await Promise.all([waited(nonce), waited(otherNonce)]);
  assert.equal((await request(receiver, "/v1/wait", { after: 0 }, undefined, nonce)).status, 409);
  assert.equal((await request(receiver, "/v1/wait", { after: 0 })).status, 429, "one hold per signed member");

  const env = sealFrom(sender, { link, toFp: receiver.fp, toBox: receiver.boxKey, n: 1,
    fields: { kind: "text", text: "Sealed synthetic sample" } });
  let woke = false;
  void ready.then(() => { woke = true; }, () => {});
  const rolledBack = await request(sender, "/v1/sync", sync(sender, { send: [env, {}] }));
  assert.equal(rolledBack.status, 400);
  assert.deepEqual((await request(receiver, "/v1/sync", sync(receiver))).data.mail, []);
  assert.equal(woke, false, "a rolled-back insertion cannot wake the recipient");

  const delivered = await request(sender, "/v1/sync", sync(sender, { send: [env] }));
  assert.deepEqual(delivered.data.sent, [env.id]);
  assert.equal(delivered.data.wake, undefined, "an older sending OS still wakes a new recipient");
  assert.deepEqual(await ready, { status: 200, data: { wake: true } });
  assert.equal(otherWoke, false, "a different member hears nothing");
  abort.abort();
  await different;

  const mail = (await request(receiver, "/v1/sync", sync(receiver))).data.mail;
  assert.deepEqual(mail.map((row: { env: { id: string } }) => row.env.id), [env.id]);
  assert.deepEqual(await request(receiver, "/v1/wait", { after: 0 }), { status: 200, data: { wake: true } }, "mail inserted before the hold still wakes");
  const hold = new AbortController();
  let duplicateWoke = false;
  const duplicateNonce = mc.newId();
  const again = request(receiver, "/v1/wait", { after: mail[0].seq }, hold.signal, duplicateNonce).then(() => { duplicateWoke = true; }, () => {});
  try {
    await waited(duplicateNonce);
    await request(sender, "/v1/sync", sync(sender, { send: [env] }));
    await sleep(40);
    assert.equal(duplicateWoke, false, "an ignored duplicate does not wake a holder");
  } finally {
    hold.abort();
    await again;
  }
  await request(receiver, "/v1/sync", sync(receiver, { ack: [mail[0].seq] }));
  assert.deepEqual((await request(receiver, "/v1/sync", sync(receiver))).data.mail, []);
});

test("relay wake releases a disconnected hold, closes a hold on Local, and bounds renewal per signed recipient", async t => {
  const { request, profile, sync, enroll, waited } = await fixture(t);
  const member = standIn("Stone"), another = standIn("Dune");
  await enroll(member, another);
  const link = (await request(member, "/v1/connect", { handle: "dune", identity: another.sign.pub })).data.id;
  await request(another, "/v1/sync", sync(another, { decisions: [{ id: link, state: "active" }] }));
  const gone = new AbortController();
  const firstNonce = mc.newId(), secondNonce = mc.newId();
  const first = request(member, "/v1/wait", { after: 0 }, gone.signal, firstNonce).catch(() => {});
  await waited(firstNonce);
  assert.equal((await request(member, "/v1/wait", { after: 0 })).status, 429);
  gone.abort();
  await first;
  // Local finishes the second hold early, so this also proves the disconnected hold released the slot.
  await sleep(50);
  const second = request(member, "/v1/wait", { after: 0 }, undefined, secondNonce);
  await waited(secondNonce);
  assert.equal((await request(member, "/v1/profile", profile(member, "local"))).status, 200);
  assert.deepEqual(await second, { status: 200, data: { wake: false } });
  // Rejected requests are charged too. Hitting one recipient's allowance leaves another's allowance independent.
  const statuses = [];
  for (let i = 0; i < 121; i++) statuses.push((await request(member, "/v1/wait", { after: 0 })).status);
  assert.equal(statuses[0], 403);
  assert.equal(statuses.at(-1), 429);
  assert.equal((await request(another, "/v1/wait", { after: -1 })).status, 400);
  const endNonce = mc.newId();
  const last = request(another, "/v1/wait", { after: 0 }, undefined, endNonce);
  await waited(endNonce);
  await request(another, "/v1/sync", sync(another, { decisions: [{ id: link, state: "closed" }] }));
  assert.deepEqual(await last, { status: 200, data: { wake: false } });
  assert.equal((await request(another, "/v1/wait", { after: 0 })).status, 403);
});

test("only the configured loopback proxy can split client allowances, with separate global ceilings", async t => {
  const address = "x-messages-client-ip";
  function dispatch(trustClientAddress: boolean) {
    const relay = createRelay(":memory:", Date.now, { trustClientAddress });
    t.after(async () => { if (!relay.listening) await listen(relay); relay.close(); });
    // Sample the pre-signature accounting without opening hundreds of thousands of sockets.
    return (ip: string, forwarded: string, path = "/v1/sync") => {
      const req = { method: "POST", url: path, socket: { remoteAddress: ip }, headers: { [address]: forwarded } };
      const res = { statusCode: 200, setHeader() {}, end() {} };
      relay.emit("request", req as unknown as IncomingMessage, res as unknown as ServerResponse);
      return res.statusCode;
    };
  }
  for (const [trusted, peer] of [[false, "127.0.0.1"], [true, "192.0.2.9"], [true, "127.0.0.1"]] as const) {
    const send = dispatch(trusted);
    for (let n = 0; n < 3600; n++) assert.equal(send(peer, "198.51.100.1"), 401);
    assert.equal(send(peer, "198.51.100.1"), 429);
    assert.equal(send(peer, "198.51.100.2"), trusted && peer === "127.0.0.1" ? 401 : 429);
    if (trusted && peer === "127.0.0.1") {
      for (let n = 0; n < 3600; n++) assert.equal(send(peer, "not an address"), 401);
      assert.equal(send(peer, "198.51.100.1, 198.51.100.2"), 429);
    }
  }
  const send = dispatch(true);
  const fill = (max: number, path: string, batch: number) => {
    for (let n = 0; n < max; n++) assert.equal(send("::1", "2001:db8::" + Math.floor(n / batch).toString(16), path), 401);
    assert.equal(send("::1", "2001:db8::ffff", path), 429);
  };
  fill(150_000, "/v1/wait", 7200);
  assert.equal(send("::1", "2001:db8::ffff"), 401);
  fill(299_999, "/v1/sync", 3600);
});

test("a quota-blocked multi-page mailbox acks its prefix and falls back to polling through restart", { timeout: 120_000 }, async t => {
  const { server, origin, request, sync, enroll } = await fixture(t);
  const sender = standIn("Briar");
  await enroll(sender);
  let receiverSign = "", syncs = 0, waits = 0;
  const firstMail: number[] = [];
  const dispatch = server.listeners("request")[0] as (req: IncomingMessage, res: ServerResponse) => void;
  server.off("request", dispatch);
  server.on("request", (req, res) => {
    if (req.url === "/v1/profile" && req.headers["x-sign"] !== sender.sign.pub)
      receiverSign = String(req.headers["x-sign"]);
    if (req.headers["x-sign"] === receiverSign && receiverSign) {
      if (req.url === "/v1/wait") waits++;
      if (req.url === "/v1/sync") {
        syncs++;
        const end = res.end.bind(res);
        res.end = ((body: string) => {
          firstMail.push(JSON.parse(body).mail?.[0]?.seq ?? 0);
          return end(body);
        }) as typeof res.end;
      }
    }
    dispatch(req, res);
  });
  const receiver = await side("Hazel", { BWOS_MESSAGES_RELAY: origin });
  t.after(async () => { await stop(receiver.srv); rmSync(receiver.box.dir, { recursive: true, force: true }); });
  const base = "/os/api/messages";
  assert.equal((await receiver.api.put(base + "/network", { mode: "public", handle: "hazel", presence: false, lastSeen: false })).status, 200);
  const { id } = (await request(sender, "/v1/connect", { handle: "hazel", identity: receiverSign })).data;
  await until(() => person(receiver, id), p => p?.state === "asked", "the test invitation");
  const path = base + "/people/" + id;
  assert.equal((await receiver.api.post(path + "/accept")).status, 200);
  const peer = await until(async () => (await request(sender, "/v1/sync", sync(sender))).data.links?.[0],
    p => p?.state === "active", "the accepted relay pair");
  await stop(receiver.srv);
  const envs = Array.from({ length: 102 }, (_, i) => sealFrom(sender, { link: id, toFp: mc.fp(receiverSign),
    toBox: peer.box, n: i + 1, fields: { kind: "text", text: "Quota fixture " + i } }));
  for (const batch of [envs.slice(0, 100), envs.slice(100)])
    assert.equal((await request(sender, "/v1/sync", sync(sender, { send: batch }))).data.sent.length, batch.length);
  const folder = join(receiver.data, "messages");
  const used = readdirSync(folder).reduce((n, name) => n + statSync(join(folder, name)).size, 0);
  const messages = async () => (await receiver.api.get(path + "?limit=200")).data.items as { seq: number; id: string }[];
  const blocked = async (quota: number) => {
    syncs = waits = 0;
    firstMail.length = 0;
    receiver.srv = await start(receiver.box, { ...receiver.env, BWOS_MESSAGES_QUOTA: String(quota) });
    await until(() => firstMail.length, n => n > 0, "the recipient to poll");
    await sleep(3250);
    assert.ok(syncs <= 4, `blocked sync count: ${syncs}`);
    assert.equal(waits, 0, "a blocked page never arms a wait");
    assert.deepEqual((await messages()).map(row => row.id), [envs[0].id]);
    await stop(receiver.srv);
  };
  await blocked(used + Buffer.byteLength(JSON.stringify(envs[0])) + 16);
  assert.ok(firstMail.at(-1)! > firstMail[0], "the relay removed the accepted prefix");
  await blocked(1);
  receiver.srv = await start(receiver.box, receiver.env);
  // Taking in the hundred held back keeps the OS too busy to answer for seconds. Past 6 s (a slow machine) it closes the
  // connection this poll is waiting on, unread (Node's keep-alive limit). Only that is asked again; any other error fails.
  const poll = () => messages().catch(e => { if (["ECONNRESET", "UND_ERR_SOCKET"].includes(e?.cause?.code)) return []; throw e; });
  const recovered = await until(poll, rows => rows.length === 102, "every message after room returns", 60_000);
  assert.deepEqual(recovered.map(row => row.id), envs.map(env => env.id));
  await until(() => waits, n => n > 0, "wait to re-arm after recovery");
});

test("blocking and reporting never wake a waiting contact or leak later activity", async t => {
  const { request, profile, sync, enroll, waited } = await fixture(t);
  const owner = standIn("Reed"), peer = standIn("River");
  await enroll(owner, peer);
  const link = (await request(peer, "/v1/connect", { handle: "reed", identity: owner.sign.pub })).data.id;
  await request(owner, "/v1/sync", sync(owner, { decisions: [{ id: link, state: "active" }] }));
  const hold = new AbortController(), nonce = mc.newId();
  let woke = false;
  const waiting = request(peer, "/v1/wait", { after: 0 }, hold.signal, nonce).then(() => { woke = true; }, () => {});
  try {
    await waited(nonce);
    const identity = peer.sign.pub;
    assert.equal((await request(owner, "/v1/report", { identity, reason: "spam" })).status, 200);
    assert.equal((await request(owner, "/v1/block", { identity, on: true })).status, 200);
    await request(owner, "/v1/profile", { ...profile(owner), presence: true, lastSeen: true });
    await request(owner, "/v1/sync", sync(owner, { active: true }));
    const next = await request(peer, "/v1/sync", sync(peer, { photoTags: { [link]: "previous" } }));
    assert.deepEqual(next.data.closed, [link]);
    assert.deepEqual(next.data.links, []);
    assert.doesNotMatch(JSON.stringify(next.data), /lastSeen|online|photoTag|Reed|river/i);
    await sleep(80);
    assert.equal(woke, false);
  } finally { hold.abort(); await waiting; }
});
