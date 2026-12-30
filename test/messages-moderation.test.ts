import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRelay } from "../server/message-relay.ts";
import { moderate } from "../server/message-moderation.ts";
import { offensive } from "../server/message-words.ts";
import * as mc from "../server/messages-crypto.ts";
import { listen, standIn, sealFrom, type StandIn } from "./messages-kit.ts";

test("whole words fold case, accents and username separators without matching ordinary names", () => {
  for (const good of ["Dick Van Dyke", "Scunthorpe", "Cassandra", "Nishiki", "Hiroshi"]) assert.ok(!offensive(good));
  for (const bad of ["pÓrn", "a_sex_word", "FÜCK!", "faggot"]) assert.ok(offensive(bad));
});

test("mailbox safety on a pre-existing database, scoped by the signature", async t => {
  const path = join(mkdtempSync(join(tmpdir(), "mail-safe-")), "old.db");
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE reserved_handles(handle TEXT PRIMARY KEY, sign TEXT NOT NULL)");
  let now = Date.now();
  // Seed an old directory. Its owners keep their profile and keys, even a name
  // the new list would reject during sign-up.
  db.exec("CREATE TABLE members(sign TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, card TEXT, box TEXT, mode TEXT, seen INTEGER, pulse INTEGER, presence INTEGER, lastSeen INTEGER)");
  const existing = ["Alba", "Bea", "Clove", "FÜCK"].map(name => standIn(name, now));
  existing.forEach((p, i) => db.prepare("INSERT INTO members VALUES(?,?,?,?,'private',?,0,0,0)")
    .run(p.sign.pub, "existing" + i, JSON.stringify(p.card), JSON.stringify(p.boxKey), now));
  const server = createRelay(path, () => now);
  const origin = "http://127.0.0.1:" + await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const call = async (who: StandIn, op: string, input: object, nonce = mc.newId()) => {
    const path = "/v1/" + op, body = Buffer.from(JSON.stringify(input)), link = who.sign.pub;
    const signature = mc.signDoor(who.sign, { method: "POST", path, at: now, nonce, body, link });
    const r = await fetch(origin + path, { method: "POST", body, headers: {
      "x-sign": link, "x-at": String(now), "x-nonce": nonce, "x-signature": signature,
    } });
    return { status: r.status, data: await r.json() };
  };
  const a = standIn("Fern"), b = standIn("Dawn"), stranger = standIn("Ash");
  const profile = (p: StandIn, handle = p.name.toLowerCase()) => call(p, "profile", {
    handle, mode: "public", presence: true, lastSeen: true, card: p.card, box: p.boxKey,
  });
  const sync = async (p: StandIn, extra = {}) => (await call(p, "sync", {
    decisions: [], ack: [], send: [], box: p.boxKey, photoTags: {}, active: true, ...extra,
  })).data;
  const find = async (p: StandIn, query: string) => (await call(p, "search", { query })).data.people;
  const peer = { identity: b.sign.pub, handle: "dawn" };
  const connect = () => call(a, "connect", peer);
  const block = (on: boolean, nonce?: string) => call(b, "block", { identity: a.sign.pub, on }, nonce);
  const fill = async () => {
    const link = (await connect()).data.id;
    const send = (from: StandIn, to: StandIn) => [sealFrom(from, {
      link, toFp: to.fp, toBox: to.boxKey, n: 1, fields: { kind: "text", text: "sample" },
    })];
    await sync(b, { decisions: [{ id: link, state: "active" }], send: send(b, a) });
    assert.equal((await sync(a, { send: send(a, b) })).links[0].online, true);
    assert.equal(db.prepare("SELECT count(*) n FROM mail").get()?.n, 2);
    return link;
  };
  for (const [i, p] of existing.entries()) {
    assert.equal((await sync(p)).safety, 1);
    assert.equal((await profile(p, "existing" + i)).status, 200);
  }
  assert.equal((await profile(standIn("FÜCK"), "good")).status, 422);
  assert.equal((await profile(standIn("Good"), "my_porn")).status, 422);
  for (const p of [a,b]) assert.equal((await profile(p)).data.safety, 1);
  assert.equal((await call(stranger, "block", { ...peer, on: true })).status, 403);
  assert.equal((await call(a, "erase", { confirm: "dawn" })).status, 400);
  await call(stranger, "erase", { identity: b.sign.pub, confirm: "dawn" });
  assert.equal((await find(a, "dawn"))[0].identity, b.sign.pub);
  for (const op of ["erase", "block", "report"]) {
    const path = "/v1/" + op, body = Buffer.from(JSON.stringify({ confirm: "dawn", identity: a.sign.pub, on: true, reason: "spam" }));
    const nonce = mc.newId(), link = b.sign.pub;
    const sig = mc.signDoor(stranger.sign, { method: "POST", path, at: now, nonce, body, link });
    const forged = await fetch(origin + path, { method: "POST", body, headers: {
      "x-sign": link, "x-at": String(now), "x-nonce": nonce, "x-signature": sig,
    } });
    assert.equal(forged.status, 401);
    await forged.body?.cancel();
  }
  const first = await fill();
  assert.equal((await block(true)).status, 200);
  assert.deepEqual(await find(a, "dawn"), []);
  assert.deepEqual(await find(b, "fern"), []);
  const missing = await call(a, "connect", { ...peer, identity: stranger.sign.pub });
  assert.deepEqual(await connect(), missing);
  assert.equal(missing.status, 404);
  const after = await sync(a, { photoTags: { [first]: "old" } });
  assert.deepEqual(after.links, []);
  assert.deepEqual(after.closed, [first]);
  assert.deepEqual(after.mail, []);
  assert.equal((await call(a, "wait", { after: 0 })).status, 403);
  const nonce = mc.newId();
  await block(false, nonce);
  await block(true);
  assert.equal((await block(false, nonce)).status, 409);
  assert.deepEqual(await connect(), missing);
  await block(false);
  const second = await fill();
  assert.notEqual(first, second);
  const report = { identity: b.sign.pub, reason: "spam", messages: [{ at: now, text: "chosen" }] };
  const ref = (await call(a, "report", report)).data.ref;
  assert.ok(ref);
  assert.equal((await call(a, "show", { ref })).status, 404);
  assert.equal(moderate(db,"count",undefined,now), 1);
  const tool = (cmd: string, ...args: string[]) => execFileSync(process.execPath,
    [join(import.meta.dirname, "../scripts/messages-moderation.ts"), cmd, ...args],
    { env: { MESSAGES_DB: path }, encoding: "utf8" }).trim();
  assert.equal(tool("count"), "1");
  assert.doesNotMatch(tool("list"), /chosen|Dawn|Fern/);
  assert.equal(JSON.parse(tool("show",ref)).reporter, a.sign.pub);
  assert.ok(!JSON.stringify(moderate(db,"list",undefined,now)).includes("chosen"));
  assert.deepEqual((moderate(db,"show",ref,now) as any).messages, report.messages);
  moderate(db,"close",ref,now);
  for (let i=1; i<20; i++) assert.ok((await call(a,"report",report)).data.ref);
  now += 61000;
  assert.equal((await call(a,"report",report)).status,429);
  assert.equal((await call(b,"report",{ ...report, identity:a.sign.pub, note:"a".repeat(1001) })).status,400);
  assert.equal((await call(b,"erase",{ confirm:"dawn" })).data.deleted,true);
  assert.equal((await call(b,"erase",{ confirm:"dawn" })).data.deleted,true);
  assert.ok((await sync(a)).closed.includes(second));
  assert.equal(db.prepare("SELECT count(*) n FROM mail").get()?.n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM pairs").get()?.n,0);
  assert.equal((await profile(stranger,"dawn")).status,409);
  assert.equal((await profile(b,"dusk")).status,200);
  // Erasing your own account must not lift somebody else's block.
  await block(true);
  assert.equal((await call(a,"erase",{ confirm:"fern" })).data.deleted,true);
  assert.equal((await profile(a,"forest")).status,200);
  assert.deepEqual(await find(a,"dusk"),[]);
  await block(false);
  moderate(db,"suspend",b.sign.pub,now);
  assert.deepEqual(await find(a,"dusk"),[]);
  assert.equal((await profile(b,"dusk")).status,403);
  moderate(db,"restore",b.sign.pub,now);
  assert.equal((await find(a,"dusk")).length,1);
  now += 91*86400000;
  assert.equal(moderate(db,"count",undefined,now),19);
  assert.throws(() => moderate(db,"show",ref,now));
  assert.equal(db.prepare("SELECT count(*) n FROM ended").get()?.n,0);
  assert.equal((await profile(standIn("Dawn",now))).status,200);
  assert.equal(moderate(db,"count",undefined,now + 365*86400000),0);
  db.exec(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<10000)
    INSERT INTO reports(ref,expires) SELECT 'test-' || n,${now + 86400000} FROM rows`);
  assert.equal((await call(a,"report", report)).status, 429, "the global cap holds even for a fresh daily allowance");
});
