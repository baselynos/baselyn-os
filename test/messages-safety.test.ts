import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { start, stop } from "./helpers.ts";
import { call, decode, FAMILY, item, linkedTo, listen, overview, person, side, standIn, until } from "./messages-kit.ts";
import { createRelay } from "../server/message-relay.ts";

const base = "/os/api/messages", net = base + "/network";
const prefs = (handle: string) => ({ handle, mode: "public", presence: true, lastSeen: true });

test("local block ends direct invites and refuses the same identity without disclosing a new card", async t => {
  const a = await side("Lee");
  t.after(() => stop(a.srv));
  const b = standIn("Dana");
  const { link } = await linkedTo(a, b);
  const path = base + "/people/" + link;
  assert.equal((await a.api.post(path + "/report", { reason: "spam", block: true })).status, 409);
  assert.equal((await a.api.post(path + "/block")).status, 200);
  assert.equal((await person(a, link)).state, "removed");
  const inv = decode((await a.api.post(base + "/invites", { url: a.box.base })).data.code);
  const answer = await call(a.box.base, "/link", { sign: b.sign, link: null }, { token: inv.token, card: b.card, box: b.boxKey });
  assert.equal(answer.status, 401);
  assert.equal(answer.data.card, undefined);
  const stranger = standIn("Aster");
  const absent = await call(a.box.base, "/link", { sign: stranger.sign, link: null },
    { token: Buffer.alloc(32).toString("base64url"), card: stranger.card, box: stranger.boxKey });
  assert.deepEqual(Object.keys(answer.data), Object.keys(absent.data));
  assert.equal((await a.api.post(net + "/unblock", { identity: b.sign.pub })).status, 200);
  assert.notEqual((await linkedTo(a, b)).link, link);
});

test("only the owner can choose incoming texts, uncover, block and erase, including while an old sync is outstanding", async t => {
  const file = join(mkdtempSync(join(tmpdir(), "message-safety-")), "mail.db");
  const relay = createRelay(file, Date.now, { abuseContact: "help@example.org" });
  const origin = "http://127.0.0.1:" + await listen(relay);
  const db = new DatabaseSync(file);
  let down = false, hold = false, release: (() => void) | undefined;
  const proxy = createServer(async (req, res) => {
    if (down) { res.writeHead(503); res.end(); return; }
    const body = [];
    for await (const b of req) body.push(b);
    const r = await fetch(origin + req.url, { method: "POST", headers: req.headers as Record<string,string>, body: Buffer.concat(body) });
    const raw = await r.text();
    if (hold && req.url === "/v1/sync") await new Promise<void>(resolve => { release = resolve; });
    res.writeHead(r.status); res.end(raw);
  });
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + await listen(proxy), BWOS_MESSAGES_POLL_MS: "350" };
  // Both OSes stop before the mailbox does: one still syncing through the stand-in would have its connection cut there,
  // and that failed the whole test on a slow machine (2026-12-30).
  const sides: Awaited<ReturnType<typeof side>>[] = [];
  t.after(async () => {
    release?.();
    await Promise.all(sides.map(s => stop(s.srv)));
    db.close();
    for (const s of [proxy, relay]) { s.closeAllConnections(); s.close(); }
  });
  const a = await side("Fern", env);
  sides.push(a);
  const b = await side("Dawn", { ...env, BWOS_MESSAGES_RELAY: origin });
  sides.push(b);
  for (const s of [a, b]) {
    const r = await s.api.put(net, prefs(s.name.toLowerCase()));
    assert.equal(r.data.safety, 1);
    assert.equal(r.data.abuseContact, "help@example.org");
    assert.equal(r.data.coverOffensive, true);
  }
  for (const [method, path] of [["GET","blocked"],["POST","report"],["POST","block"],["POST","delete"]]) {
    for (const h of [{ cookie: "bwos=" + FAMILY }, { authorization: "Bearer sample" }])
      assert.equal((await a.api.raw(method, net + "/" + path, undefined, h)).status,403);
  }
  const search = async () => (await b.api.post(base + "/search", { query: "fern" })).data.people;
  const [peer] = await search();
  const profileReport = await b.api.post(net + "/report", { ...peer, reason: "other", block: false });
  assert.ok(profileReport.data.ref);
  assert.equal((await b.api.post(net + "/report", { ...peer, messages: ["anything"], reason: "spam", block: false })).status,400);
  const id = (await b.api.post(base + "/connect", peer)).data.id;
  const path = base + "/people/" + id;
  await until(() => person(a,id), x => x?.state === "asked", "request");
  await a.api.post(path + "/accept");
  await until(() => person(b,id), x => x?.state === "active", "accepted");
  const sent = (await b.api.post(path + "/text", { text: "FüCK " + "z".repeat(2100) })).data.item;
  await until(() => item(a,id,sent.id), x => x?.covered === "words", "covered");
  assert.equal((await person(a,id)).last, "Covered message");
  await a.api.put(base + "/settings", { coverOffensive: false });
  assert.equal((await item(a,id,sent.id)).covered, undefined);
  const picture = Buffer.from("sample").toString("base64");
  const photo = async () => {
    const r = await b.api.post(path + "/upload", { offset: 0, size: 6, data: picture, mime: "image/png", name: "photo.png" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return until(() => item(a,id,r.data.id), Boolean, "picture");
  };
  const first = await photo();
  assert.equal(first.covered, "picture");
  await a.api.post(path + "/items/" + first.id + "/uncover");
  assert.equal((await photo()).covered, undefined);
  await a.api.put(base + "/settings", { coverOffensive: true });
  assert.equal((await a.api.post(path + "/items/" + sent.id + "/uncover")).data.item.covered, undefined);
  assert.equal((await item(a,id,sent.id)).covered, undefined);
  const own = (await a.api.post(path + "/text", { text: "Private" })).data.item;
  const locked = (await b.api.post(path + "/locked", { label: "Private", secret: "sample", opens: 1, expires: "1h", anyway: true })).data.item;
  await until(() => item(a,id,locked.id), Boolean, "locked note");
  const report = (messages: string[], block = false) => a.api.post(path + "/report", { messages, block, reason: "spam", note: "chosen" });
  for (const bad of [[own.id], [locked.id], [first.id], Array(11).fill(sent.id)]) assert.equal((await report(bad)).status,400);
  assert.equal(db.prepare("SELECT count(*) n FROM reports").get()?.n, 1);
  const result = await report([sent.id], true);
  assert.ok(result.data.ref);
  const row = db.prepare("SELECT messages FROM reports WHERE ref=?").get(result.data.ref);
  assert.deepEqual(JSON.parse(String(row?.messages)), [{ at: sent.at, text: sent.text.slice(0,2000) }]);
  assert.equal((await person(a,id)).state, "removed");
  assert.equal((await item(a,id,sent.id)).text, sent.text);
  assert.deepEqual(await search(), []);
  const [entry] = (await a.api.get(net + "/blocked")).data.people;
  assert.equal(entry.handle, "dawn");
  assert.equal((await a.api.post(net + "/unblock", entry)).status, 200);
  assert.equal((await search()).length, 1);
  const newId = (await b.api.post(base + "/connect", peer)).data.id;
  await until(() => person(a,newId), x => x?.state === "asked", "fresh request");
  assert.equal((await a.api.post(net + "/delete", { confirm: "dawn" })).status, 400);
  hold = true;
  await until(() => !!release, Boolean, "pending sync");
  down = true;
  assert.deepEqual((await a.api.post(net + "/delete", { confirm: "fern" })).data, { deletePending: true });
  hold = false; release?.();
  assert.equal((await a.api.put(net,prefs("newname"))).status,409);
  assert.equal((await a.api.post(base + "/invites",{ url: a.box.base })).status,409);
  assert.equal((await a.api.post(base + "/people/" + newId + "/accept")).status,409);
  assert.equal((await overview(a)).network.deletePending,true);
  await stop(a.srv);
  a.srv = await start(a.box, a.env);
  assert.equal((await overview(a)).network.deletePending,true);
  down = false;
  await until(() => overview(a), o => !o.network.deletePending, "automatic deletion");
  await until(() => person(b,newId), x => x?.state === "ended", "other sees ordinary closure");
  assert.equal((await a.api.put(net,prefs("fern"))).status,409);
  assert.equal((await a.api.put(net,prefs("newname"))).status,200);
  assert.equal((await item(a,id,sent.id)).text, sent.text);
  // An upgraded, already registered OS starts with the switch off.
  await stop(a.srv);
  const links = join(a.data,"messages","links.json");
  const state = JSON.parse(readFileSync(links,"utf8"));
  delete state.settings.coverOffensive;
  delete state.network.safety;
  writeFileSync(links, JSON.stringify(state));
  a.srv = await start(a.box, a.env);
  const upgraded = await until(() => overview(a), o => o.network.safety === 1, "capability learned");
  assert.equal(upgraded.network.coverOffensive,false);
  const dawn = (await a.api.post(base + "/search", { query: "dawn" })).data.people[0];
  down = true;
  const offline = await a.api.post(net + "/block", dawn);
  assert.equal(offline.status, 503);
  assert.deepEqual((await a.api.get(net + "/blocked")).data.people.map((p: any) => p.handle), ["dawn"]);
  down = false;
  await until(() => db.prepare("SELECT count(*) n FROM blocked").get()?.n, n => n === 1, "retry a lost block");
});

test("a covered text stays covered in a chat that outlives the account, and Show still works there", async t => {
  const relay = createRelay(join(mkdtempSync(join(tmpdir(), "message-safety-")), "mail.db"), Date.now, {});
  const env = { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + await listen(relay), BWOS_MESSAGES_POLL_MS: "350" };
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  const a = await side("Fern", env);
  t.after(() => stop(a.srv));
  const b = await side("Dawn", env);
  t.after(() => stop(b.srv));
  for (const s of [a, b]) assert.equal((await s.api.put(net, prefs(s.name.toLowerCase()))).status, 200);
  const [peer] = (await b.api.post(base + "/search", { query: "fern" })).data.people;
  const id = (await b.api.post(base + "/connect", peer)).data.id, path = base + "/people/" + id;
  await until(() => person(a,id), x => x?.state === "asked", "request");
  await a.api.post(path + "/accept");
  await until(() => person(b,id), x => x?.state === "active", "accepted");
  const sent = (await b.api.post(path + "/text", { text: "FüCK this" })).data.item;
  await until(() => item(a,id,sent.id), x => x?.covered === "words", "covered");
  assert.ok((await a.api.post(net + "/delete", { confirm: "fern" })).data.deleted);
  for (const again of [false, true]) {
    if (again) { await stop(a.srv); a.srv = await start(a.box, a.env); }
    assert.equal((await item(a,id,sent.id)).covered, "words");
    assert.equal((await person(a,id)).last, "Covered message");
  }
  assert.equal((await a.api.post(path + "/items/" + sent.id + "/uncover")).data.item.covered, undefined);
  assert.equal((await item(a,id,sent.id)).text, sent.text);
});

test("an older mailbox never offers the new account actions", async t => {
  const server = createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify(req.url === "/v1/profile" ? { handle: "fern" } : { links: [], sent: [], mail: [], closed: [] }));
  });
  const a = await side("Fern", { BWOS_MESSAGES_RELAY: "http://127.0.0.1:" + await listen(server) });
  t.after(async () => { await stop(a.srv); server.closeAllConnections(); server.close(); });
  assert.equal((await a.api.put(net,prefs("fern"))).data.safety,undefined);
  assert.equal((await a.api.post(net + "/delete",{ confirm:"fern" })).status,409);
});
