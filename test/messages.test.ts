// Messages (server/messages.ts, docs/MESSAGES.md): two throwaway OSes on loopback, Robin's (it makes the invite, so it's
// the host) and Sam's (it pastes it: the caller), plus stand-ins in this process for what no honest OS would send: a
// tampered or replayed envelope, a message for someone else, a stale one, a changed card key, a door that redirects or
// answers too much. All names are made up; every key is made fresh here.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_KEY, TOKEN, start, stop } from "./helpers.ts";
import * as mc from "../server/messages-crypto.ts";
import {examples,envelope,received} from "../src/studio/skin.ts";
import { INVITE_PREFIX } from "../src/lib/messages.ts";
import {
  CALLER, DOOR, FAMILY, VIEWER, call, callOf, decode, encode, holding, item, linkedTo, listen, notes, overview, person, side, sleep,
  standIn, thread, until, type Side, yesTo, yesJoin
} from "./messages-kit.ts";

let robin: Side, sam: Side, link = "";
before(async () => { [robin, sam] = await Promise.all([side("Robin"), side("Sam")]); });
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

// ── who may use it ───────────────────────────────────────
test("the owner's own sign-in only: agent keys, family and viewer sign-ins are refused, and it's off until switched on", async () => {
  const agent = { authorization: `Bearer ${AGENT_KEY}` };
  for (const [method, path] of [["GET", "/os/api/messages"], ["POST", "/os/api/messages/invites"], ["POST", "/os/api/messages/join"], ["GET", "/os/api/messages/people/x"]]) {
    for (const headers of [agent, { ...agent, cookie: `bwos=${TOKEN}` }, { cookie: `bwos=${FAMILY}` }, { cookie: `bwos=${VIEWER}` }, { cookie: `bwos=${CALLER}` }, { cookie: `bwos=${TOKEN}`, authorization: "" }]) {
      const r = await fetch(robin.box.base + path, { method, headers: { ...headers, "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
      assert.equal(r.status, 403, `${method} ${path} with ${Object.keys(headers).join("+")}`);
    }
  }
  assert.equal((await fetch(`${robin.box.base}/os/api/agent/messages`, { headers: agent })).status, 404, "there's no agent route");
  const actions = (await (await fetch(`${robin.box.base}/os/api/agent/actions`, { headers: agent })).json()) as any;
  assert.ok(!JSON.stringify(actions).toLowerCase().includes("messages."), "and no agent action or MCP tool");
  assert.equal((await robin.api.get("/os/api/messages")).status, 200, "the owner's cookie opens it");

  // off: the owner's routes and the door are gone, and come back
  assert.equal((await robin.api.put("/os/api/features", { messages: false })).status, 200);
  assert.equal((await robin.api.get("/os/api/messages")).status, 404);
  assert.equal((await fetch(`${robin.box.base}${DOOR}/link`, { method: "POST", body: "{}" })).status, 404);
  assert.equal((await robin.api.put("/os/api/features", { messages: true })).status, 200);
  assert.equal((await robin.api.get("/os/api/messages")).status, 200);
});

test("no file route reaches data/messages", async () => {
  await robin.api.get("/os/api/messages"); // (made on first look: this OS's card key)
  const ident = JSON.parse(readFileSync(join(robin.data, "messages", "identity.json"), "utf8"));
  const priv = ident.sign.priv as string;
  assert.equal(statSync(join(robin.data, "messages")).mode & 0o777, 0o700);
  assert.equal(statSync(join(robin.data, "messages", "identity.json")).mode & 0o777, 0o600);
  const q = encodeURIComponent;
  for (const path of ["/os/api/files/list?ws=0&path=messages", "/os/api/files/read?ws=0&path=messages/identity.json", "/os/api/files/raw?ws=0&path=messages/identity.json",
    "/os/api/files/raw?ws=0&path=messages/links.json", `/os/api/doc?path=${q(join(robin.data, "messages", "identity.json"))}`, `/os/api/doc/raw?path=${q(join(robin.data, "messages", "identity.json"))}`]) {
    const r = await robin.api.get(path);
    assert.notEqual(r.status, 200, path);
    assert.ok(!JSON.stringify(r.data).includes(priv), `${path} never shows the key`);
  }
});

// ── linking ──────────────────────────────────────────────
test("linking: Sam pastes Robin's invite, Robin says yes, and both see the same twelve check words", async () => {
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  assert.equal(inv.status, 200, JSON.stringify(inv.data));
  assert.ok(inv.data.code.startsWith(INVITE_PREFIX));
  const raw = decode(inv.data.code);
  assert.deepEqual(Object.keys(raw).sort(), ["card", "token", "url", "v"]);
  assert.equal(raw.card.name, "Robin");
  assert.ok(!readFileSync(join(robin.data, "messages", "links.json"), "utf8").includes(raw.token), "the OS keeps only the token's hash");

  const joined = await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  link = joined.data.person.id;
  assert.equal(joined.data.person.name, "Robin");
  assert.equal(joined.data.person.state, "waiting");
  assert.equal(JSON.parse(readFileSync(join(sam.data, "messages", "links.json"), "utf8")).links[0].key, undefined, "there's no link key: every call is signed");

  const asked = await person(robin, link);
  assert.equal(asked.state, "asked");
  assert.equal(asked.name, "Sam");
  await until(() => notes(robin), (n) => n.some((x) => x.title === "Sam wants to connect"), "Robin's notice");

  // the invite is used: a second paste, or the same token again, is refused; a token nobody made is too
  assert.equal((await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) })).status, 409, "already linked");
  const x = standIn("X");
  const again = await call(robin.box.base, "/link", { sign: x.sign, link: null }, { token: raw.token, card: x.card, box: x.boxKey });
  assert.equal(again.status, 410);
  const wrong = await call(robin.box.base, "/link", { sign: x.sign, link: null }, { token: mc.b64u(randomBytes(32)), card: x.card, box: x.boxKey }, { headers: { "x-forwarded-for": "203.0.113.7" } });
  assert.equal(wrong.status, 401);
  assert.equal((await sam.api.post("/os/api/messages/join", { code: "bwos-people:v1:not-really" })).status, 400);

  // nothing goes before the yes
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "hello?" })).status, 409);
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/accept`)).status, 200);
  await until(() => person(sam, link), (p) => p?.state === "active", "Sam to hear the yes (through the held inbox)");
  await until(() => notes(sam), (n) => n.some((x) => x.title === "Robin said yes"), "Sam's notice");

  const a = (await robin.api.get(`/os/api/messages/people/${link}/check`)).data, b = (await sam.api.get(`/os/api/messages/people/${link}/check`)).data;
  assert.equal(a.words.length, 12);
  assert.deepEqual(a.words, b.words, "the same twelve words on both screens");
  assert.equal(a.checked, false);
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/check`, { match: false })).status, 400);
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/check`, { match: true })).data.person.checked, true);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/check`, { match: true })).data.person.checked, true);
});

// ── text, both ways ──────────────────────────────────────
test("text both ways: the held inbox brings Robin's at once, receipts come back, and the read switch is honored", async () => {
  const s1 = await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Gate code changed.\nNew one is on the fridge." });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  const m1 = s1.data.item.id;
  const got = await until(() => item(robin, link, m1), (i) => !!i, "Robin to get Sam's message");
  assert.equal(got.dir, "in");
  assert.equal(got.text, "Gate code changed.\nNew one is on the fridge.");
  const n = await until(() => notes(robin), (x) => x.some((y) => y.title === "New message from Sam"), "the notice");
  assert.equal(n.find((y) => y.title === "New message from Sam").body, "", "who, never a word of it");
  await until(() => item(sam, link, m1), (i) => i?.out?.state === "delivered", "Sam's copy to say delivered");

  const t0 = Date.now();
  const r1 = await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Thanks. See https://example.com/notes and https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
  const m2 = r1.data.item.id;
  const there = await until(() => item(sam, link, m2), (i) => !!i, "Sam to get Robin's message");
  assert.ok(Date.now() - t0 < 8000, `came through the held request, not the 10 s carry loop (${Date.now() - t0} ms)`);
  assert.deepEqual(there.links.map((l: any) => l.youtube), [null, "dQw4w9WgXcQ"], "the receiver's OS reads the links itself");
  await until(() => item(robin, link, m2), (i) => i?.out?.state === "delivered", "Robin's copy to say delivered");
  await until(() => existsOut(robin), (x) => !x, "picked up and acknowledged: nothing waits on Robin's OS");

  // read: Sam reads, Robin sees it
  const th = await thread(sam, link);
  assert.ok((await person(sam, link)).unread >= 1);
  await sam.api.post(`/os/api/messages/people/${link}/read`, { upTo: th.items.at(-1).seq });
  assert.equal((await person(sam, link)).unread, 0);
  await until(() => item(robin, link, m2), (i) => !!i?.out?.readAt, "Robin to see it was read");
  // opened and watched
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/seen`, { msg: m2, what: "watched" })).status, 200);
  await until(() => item(robin, link, m2), (i) => !!i?.out?.watchedAt, "Robin to see it was watched");
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/seen`, { msg: m1, what: "opened" })).status, 404, "only a message that came in");

  // Sam turns receipts off: Robin's OS hears so, and a read no longer goes back
  assert.equal((await sam.api.put("/os/api/messages/settings", { receipts: false })).data.settings.receipts, false);
  await until(() => person(robin, link), (p) => p?.theirReceipts === false, "Robin to hear receipts are off");
  const m3 = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "One more." })).data.item.id;
  const in3 = await until(() => item(sam, link, m3), (i) => !!i, "Sam to get it");
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/seen`, { msg: m3, what: "watched" })).status, 400, "watched: only a message with a video");
  await sam.api.post(`/os/api/messages/people/${link}/read`, { upTo: in3.seq });
  await until(() => item(robin, link, m3), (i) => i?.out?.state === "delivered", "delivered still goes back");
  await sleep(1500);
  assert.equal((await item(robin, link, m3)).out.readAt, undefined, "but not read");
  await sam.api.put("/os/api/messages/settings", { receipts: true });
  await until(() => person(robin, link), (p) => p?.theirReceipts === true, "receipts back on");

  // limits: too long is refused, never cut; an empty one too
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "x".repeat(8001) })).status, 413);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "   " })).status, 400);
  const big = await alone(`${sam.box.base}/os/api/messages/people/${link}/text`, JSON.stringify({ text: "y".repeat(200_000) }));
  assert.ok(big === null || big === 413, `a body past the cap is refused (${big})`);
  assert.equal((await person(sam, link)).state, "active", "and nothing changed");
});
/** One POST on a connection of its own (the OS cuts a connection whose body runs past its cap: fetch's shared pool would
 *  hand that dead connection to the next call). Its status, or null when the connection was cut first. */
const alone = (url: string, body: string) => new Promise<number | null>((done) => {
  const r = httpRequest(url, { method: "POST", agent: false, headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => { res.resume(); done(res.statusCode ?? null); });
  r.on("error", () => done(null));
  r.end(body);
});
const existsOut = (s: Side) => { try { return JSON.parse(readFileSync(join(s.data, "messages", `out-${link}.json`), "utf8")).items.length > 0; } catch { return false; } };

// ── locked notes ─────────────────────────────────────────
test("a portable skin reaches the recipient as sealed data and opens as a draft", async () => {
  const sent=await sam.api.post(`/os/api/messages/people/${link}/text`,{text:envelope(examples[1])});
  assert.equal(sent.status,200);
  const got=await until(()=>item(robin,link,sent.data.item.id),i=>!!i,"skin delivered");
  assert.deepEqual(received(got.text),examples[1]);
  assert.equal(got.links?.length??0,0);
});

test("a locked note: the value is never on the sender's disk, opens once on purpose, then it's gone from the receiver's disk", async () => {
  const secret = "pw-" + randomBytes(9).toString("hex");
  const sent = await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Wi-Fi at the shop", username: "shop-guest", secret, note: "Ask before sharing." });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const msg = sent.data.item.id;
  assert.equal(sent.data.item.locked.label, "Wi-Fi at the shop");
  assert.ok(!JSON.stringify(sent.data).includes(secret));
  assert.deepEqual(holding(robin.data, secret), [], "the sender never keeps the value in a form it can read");

  const card = await until(() => item(sam, link, msg), (i) => !!i, "Sam to get the locked note");
  assert.equal(card.locked.state, "sealed");
  assert.equal(card.locked.label, "Wi-Fi at the shop");
  assert.ok(!JSON.stringify(await thread(sam, link)).includes(secret), "the card shows the label only");
  assert.ok(!JSON.stringify(await overview(sam)).includes(secret));
  const n = await until(() => notes(sam), (x) => x.some((y) => y.title === "Robin sent a locked note"), "the notice");
  assert.equal(n.find((y) => y.title === "Robin sent a locked note").body, "", "the notice says nothing of it");
  assert.deepEqual(holding(sam.data, secret).map((p) => p.replace(sam.data, "")), [`/messages/locked-${link}.json`], "on Sam's disk only in the locked notes' own file");
  // the sender's sealed copy is gone once Sam's OS took it
  await until(() => item(robin, link, msg), (i) => i?.out?.state === "delivered", "delivered");
  await until(() => readFileSync(join(robin.data, "messages", `out-${link}.json`), "utf8"), (f) => !f.includes(msg), "the envelope to leave Robin's queue after the acknowledgment");

  const opened = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/open`);
  assert.equal(opened.status, 200);
  assert.deepEqual(opened.data.value, { label: "Wi-Fi at the shop", username: "shop-guest", secret, url: "", note: "Ask before sharing." });
  assert.equal(opened.data.state, "cleared");
  assert.deepEqual(holding(sam.data, secret), [], "opened once: gone from Sam's disk");
  const again = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/open`);
  assert.equal(again.status, 410);
  assert.equal(again.data.state, "cleared");
  assert.equal((await item(sam, link, msg)).locked.state, "cleared", "the card stays: Opened and cleared");
  await until(() => item(robin, link, msg), (i) => !!i?.out?.openedAt, "Robin to see it was opened");

  // three opens, one of them into the Vault for one of Sam's agents (server-side; the value never comes back)
  const secret2 = "tok-" + randomBytes(9).toString("hex");
  const m2 = (await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Shop API", secret: secret2, opens: 3, expires: "7d" })).data.item.id;
  await until(() => item(sam, link, m2), (i) => !!i, "the second note");
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/vault`, { profile: "nobody", name: "SHOP_API" })).status, 400);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/vault`, { profile: "default", name: "lower" })).status, 400);
  const v = await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/vault`, { profile: "default", name: "SHOP_API" });
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.ok(!JSON.stringify(v.data).includes(secret2));
  assert.equal(v.data.opensLeft, 2);
  assert.ok(readFileSync(join(sam.box.dir, "home", ".hermes", ".env"), "utf8").includes(`SHOP_API=${secret2}`), "it's in the agent's Vault");
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/open`)).data.opensLeft, 1);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/open`)).data.opensLeft, 0);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/locked/${m2}/open`)).status, 410);
  assert.deepEqual(holding(sam.data, secret2), []);

  // what a locked note may hold
  for (const bad of [{ label: "", secret: "x" }, { label: "x", secret: "" }, { label: "x", secret: "y", opens: 2 }, { label: "x", secret: "y", expires: "2d" }, { label: "x", secret: "y", url: "javascript:alert(1)" }]) {
    assert.equal((await robin.api.post(`/os/api/messages/people/${link}/locked`, bad)).status, 400, JSON.stringify(bad));
  }
});

// ── asks ─────────────────────────────────────────────────
test("an ask: Sam answers with one call and a line, Robin sees the answer and gets a notice", async () => {
  const a = await robin.api.post(`/os/api/messages/people/${link}/ask`, { title: "OK to order the parts?", detail: "About $240 at the supply house." });
  assert.equal(a.status, 200, JSON.stringify(a.data));
  const msg = a.data.item.id;
  assert.deepEqual(a.data.item.ask.choices, ["Approve", "Not yet"], "the default choices");
  const got = await until(() => item(sam, link, msg), (i) => !!i, "Sam to get the question");
  assert.equal(got.ask.title, "OK to order the parts?");
  await until(() => notes(sam), (n) => n.some((x) => x.title === "Robin is asking for an OK" && x.body === ""), "the notice says who, not the question");
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/asks/${msg}/answer`, { choice: "Maybe" })).status, 400);
  const ans = await sam.api.post(`/os/api/messages/people/${link}/asks/${msg}/answer`, { choice: "Approve", line: "Go ahead." });
  assert.equal(ans.status, 200, JSON.stringify(ans.data));
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/asks/${msg}/answer`, { choice: "Not yet" })).status, 409, "answered once");
  await until(() => item(robin, link, msg), (i) => i?.ask?.answer?.choice === "Approve", "Robin to see the answer");
  assert.equal((await item(robin, link, msg)).ask.answer.line, "Go ahead.");
  await until(() => notes(robin), (n) => n.some((x) => x.title === "Sam answered" && x.body === ""), "Robin's notice");
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/ask`, { title: "Pick", choices: ["A", "A"] })).status, 400);
});

// ── a stand-in caller: what an honest OS never sends ─────
test("the door checks every envelope: tampered, wrong receiver, replayed, stale, wrong link, forged, oversize; another key changes nothing", async () => {
  const kit = standIn("Kit");
  const { link: kl, pin, hostBox: robinBox } = await linkedTo(robin, kit, { accept: false });
  const robinFp = mc.fp(pin);
  assert.ok(robinBox, "Robin's box key, signed by Robin's card key");
  const as = { sign: kit.sign, link: kl };
  // before the yes: a send is turned away before its body is read (plainly: nothing is signed before a call is proved)
  assert.equal((await call(robin.box.base, "/send", as, { envs: [] })).status, 401);
  await robin.api.post(`/os/api/messages/people/${kl}/accept`);

  let n = 0;
  const seal = (fields: Record<string, unknown>, o: Partial<{ id: string; at: number; to: string; from: string; bodyLink: string; envLink: string; sign: mc.KeyPair; box: { id: string; pub: string } }> = {}) => {
    const id = o.id ?? mc.newId();
    const body = Buffer.from(JSON.stringify({ v: 1, id, link: o.bodyLink ?? kl, from: o.from ?? kit.fp, to: o.to ?? robinFp, n: ++n, at: o.at ?? Date.now(), ...fields }));
    return mc.seal({ id, link: o.envLink ?? kl, body, sign: o.sign ?? kit.sign, to: o.box ?? { id: robinBox.id, pub: robinBox.pub } });
  };
  const send = (envs: unknown[]) => call(robin.box.base, "/send", as, { box: kit.boxKey, envs });
  const dropped = async () => (await overview(robin)).dropped as number;
  const count = async () => (await thread(robin, kl)).items.length as number;

  const good = seal({ kind: "text", text: "Hello from Kit." });
  const r1 = await send([good]);
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  assert.deepEqual(r1.data.results, [{ id: good.id, ok: true }]);
  assert.equal(await count(), 1);
  const base = await dropped();

  const flip = (s: string, at: number) => { const b = Buffer.from(s, "base64url"); b[at] ^= 1; return b.toString("base64url"); };
  const whole = seal({ kind: "text", text: "x" });
  const cases: [string, mc.Envelope][] = [
    // one byte of this very envelope, every other byte as it was sealed
    ["tampered", { ...whole, ct: flip(whole.ct, 40) }],
    ["for someone else", seal({ kind: "text", text: "x" }, { to: mc.fp(mc.signPair().pub) })],
    ["stale", seal({ kind: "text", text: "x" }, { at: Date.now() - 31 * 86_400_000 })],
    ["from the future", seal({ kind: "text", text: "x" }, { at: Date.now() + 3 * 86_400_000 })],
    ["another link in the body", seal({ kind: "text", text: "x" }, { bodyLink: mc.newId() })],
    ["signed by another key", seal({ kind: "text", text: "x" }, { sign: mc.signPair() })],
    ["sealed to a box Robin doesn't have", seal({ kind: "text", text: "x" }, { box: { id: mc.newId(12), pub: mc.boxPair().pub } })],
    ["not from Kit", seal({ kind: "text", text: "x" }, { from: robinFp })],
    ["a kind nobody knows", seal({ kind: "teleport", text: "x" })],
    ["a text too long", seal({ kind: "text", text: "z".repeat(8001) })],
  ];
  // (the envelope's own link must be this link too: that one the door can't even take as this link's)
  for (const [what, env] of cases) {
    const r = await send([env]);
    assert.equal(r.status, 200, what);
    assert.equal(r.data.results.length, 1, what);
    assert.equal(r.data.results[0].id, env.id, what);
    assert.equal(r.data.results[0].ok, false, what);
  }
  assert.equal(await dropped(), base + cases.length, "each one dropped and counted");
  assert.equal(await count(), 1, "and none of them shown");

  // replay: the same envelope again is taken as already here, and shown once
  assert.deepEqual((await send([good])).data.results, [{ id: good.id, ok: true }]);
  assert.equal(await count(), 1, "a replay shows nothing new");
  assert.equal(await dropped(), base + cases.length);

  // shapes the door won't take at all
  const huge = { ...good, ct: Buffer.alloc(70 * 1024).toString("base64url") };
  assert.equal((await send([huge])).status, 400, "an envelope past 64 KiB");
  assert.equal((await send([{ ...good, extra: 1 }])).status, 400, "an envelope with a field it doesn't have");
  assert.equal((await send(Array.from({ length: 33 }, () => good))).status, 400, "more than 32 in one send");
  assert.equal((await call(robin.box.base, "/send", as, null, { raw: "x".repeat(1_200_000) })).status, 413, "a body past the cap");

  // the other way: what Robin sends Kit is sealed to Kit's box, signed by Robin's card key, and gone once acknowledged
  const out = (await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: "Hi Kit." })).data.item.id;
  const inbox = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 });
  assert.equal(inbox.status, 200);
  assert.ok(inbox.signedBy(pin));
  assert.equal(inbox.data.card.sign, pin);
  const mine = inbox.data.items.map((i: any) => ({ seq: i.seq, body: JSON.parse(mc.open(mc.envelopeOf(i.env)!, (id) => (id === kit.boxKey.id ? kit.box : null), pin).body.toString("utf8")) }));
  const hi = mine.find((m: any) => m.body.id === out);
  assert.ok(hi, "Robin's message opens with Kit's box key");
  assert.deepEqual([hi.body.kind, hi.body.text, hi.body.to, hi.body.from, hi.body.link], ["text", "Hi Kit.", kit.fp, robinFp, kl]);
  const ct = inbox.data.items.find((i: any) => i.env.id === out).env.ct as string;
  assert.ok(holding(robin.data, ct.slice(0, 40)).length > 0, "(waiting in Robin's queue)");
  const last = inbox.data.items.at(-1).seq;
  assert.equal((await call(robin.box.base, "/ack", as, { q: inbox.data.q, upTo: last, box: kit.boxKey })).status, 200);
  assert.deepEqual(holding(robin.data, ct.slice(0, 40)), [], "acknowledged: the sealed copy is gone from Robin's disk");
  await until(() => item(robin, kl, out), (i) => i?.out?.state === "sent", "Robin's copy says it went");

  // another card key on the same link: refused, and nothing changes (a copied link id is worth nothing)
  const other = await call(robin.box.base, "/send", { sign: mc.signPair(), link: kl }, { envs: [seal({ kind: "text", text: "New phone." })] });
  assert.equal(other.status, 401);
  assert.equal((await person(robin, kl)).state, "active");
  assert.equal(await count(), 2, "Kit's message and Robin's: the other key added nothing");
});

test("a caller's removal reaches the host sealed; a host's removal reaches the caller's held inbox, signed", async () => {
  const kit = standIn("Lee");
  const { link: kl, pin } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link: kl };
  // Robin removes Lee: Lee's next knock (a held one too) hears the link is over
  const { q } = (await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 })).data;
  const held = call(robin.box.base, "/inbox", as, { q, after: 0, wait: 20 });
  await sleep(300);
  const t0 = Date.now();
  assert.equal((await robin.api.del(`/os/api/messages/people/${kl}`)).status, 200);
  const r = await held;
  assert.equal(r.status, 410, JSON.stringify(r.data));
  assert.ok(r.signedBy(pin), "and Robin's OS signed it");
  assert.ok(Date.now() - t0 < 5000, "the held request answered at once");
  assert.equal((await person(robin, kl)).state, "removed");
  // forgotten: the thread and the person go too; the door still says, signed, that the link ended
  assert.equal((await robin.api.del(`/os/api/messages/people/${kl}?forget=1`)).status, 200);
  assert.equal(await person(robin, kl), undefined);
  const gone = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 });
  assert.equal(gone.status, 410);
  assert.equal(gone.data.state, "ended");
  assert.ok(gone.signedBy(pin));
});

// ── a stand-in host: a door that redirects, answers too much, or isn't the invite's ──
test("calling out: a redirect is never followed, an oversize answer is refused, the invite's card must answer", async () => {
  const host = standIn("Max");
  let mode: "redirect" | "huge" | "otherCard" = "redirect", knocks = 0, pulls = 0, caught = 0, unsigned = 0, samSign = "";
  const lk = mc.newId();
  const catcher = createServer((_q, res) => { caught++; res.end("{}"); });
  const port = await listen(catcher);
  const fake = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks), nonce = String(req.headers["x-bwos-nonce"] ?? "");
    if (req.url === `${DOOR}/link`) samSign = JSON.parse(body.toString()).card.sign;
    const say = (data: Record<string, unknown>, by = host) => {
      const bytes = Buffer.from(JSON.stringify({ ...data, card: by.card, box: by.boxKey }));
      const sig = mc.signAnswer(by.sign, { status: 200, body: bytes, call: callOf("POST", req.url!, req.headers, body), caller: samSign });
      res.writeHead(200, { "content-type": "application/json", "x-bwos-sig": sig });
      res.end(bytes);
    };
    if (req.url === `${DOOR}/link`) {
      return say({ state: "waiting", link: lk }, mode === "otherCard" ? standIn("Max") : host);
    }
    knocks++;
    if (req.url !== `${DOOR}/remove`) pulls++;
    const ok = mc.verifyDoor(samSign, { method: "POST", path: req.url!, link: String(req.headers["x-bwos-link"]), at: Number(req.headers["x-bwos-at"]), nonce, body }, req.headers["x-bwos-sig"]);
    if (!ok) unsigned++;
    if (mode === "redirect") { res.writeHead(302, { location: `http://127.0.0.1:${port}/steal` }); return res.end(); }
    say({ state: "waiting", pad: "p".repeat(3 * 1024 * 1024) });
  });
  const fp = await listen(fake);
  try {
    const invite = (card: mc.Card) => encode({ v: 1, url: `http://127.0.0.1:${fp}`, token: mc.b64u(randomBytes(32)), card });
    mode = "otherCard";
    const wrongCard = await sam.api.post("/os/api/messages/join", { code: invite(host.card), local: yesTo(invite(host.card)) });
    assert.equal(wrongCard.status, 409, "a door answering signed by another card key than the invite's: not linked");
    mode = "redirect";
    const j = await sam.api.post("/os/api/messages/join", { code: invite(host.card), local: yesTo(invite(host.card)) });
    assert.equal(j.status, 200, JSON.stringify(j.data));
    assert.equal(j.data.person.state, "waiting");
    await until(() => knocks, (k) => k >= 2, "Sam's OS to knock (and try again)");
    assert.equal(caught, 0, "the redirect was never followed");
    assert.equal(unsigned, 0, "every knock is signed by Sam's card key");
    mode = "huge";
    const before = knocks;
    await until(() => knocks, (k) => k >= before + 2, "more knocks");
    assert.equal((await person(sam, lk)).state, "waiting", "an answer past the cap changes nothing");
    assert.equal(caught, 0);
    assert.equal((await sam.api.del(`/os/api/messages/people/${lk}?forget=1`)).status, 200);
    // (the removal itself is told to the other OS, once; an inbox call already on its way may still land)
    const stopped = pulls;
    await sleep(1500);
    assert.ok(pulls <= stopped + 1, `taken off: no more asking (${pulls - stopped} after)`);
  } finally {
    fake.closeAllConnections(); fake.close(); catcher.close();
  }
  // a door that isn't there: said plainly
  const gone = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: "http://127.0.0.1:9", token: mc.b64u(randomBytes(32)), card: host.card })));
  assert.equal(gone.status, 502);
  assert.match(gone.data.error, /Can't reach 127\.0\.0\.1:9\. .*reachable/);
  // an address the fence never calls
  const meta = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: "http://169.254.169.254", token: mc.b64u(randomBytes(32)), card: host.card })));
  assert.equal(meta.status, 400);
});

// ── expiry ───────────────────────────────────────────────
test("a locked note that runs out of time is wiped from the receiver's disk, and its card says Expired", async () => {
  const secret = "late-" + randomBytes(9).toString("hex");
  const msg = (await robin.api.post(`/os/api/messages/people/${link}/locked`, { label: "Alarm code", secret, expires: "1h" })).data.item.id;
  await until(() => item(sam, link, msg), (i) => !!i, "Sam to get it");
  assert.equal(holding(sam.data, secret).length, 1, "(on Sam's disk, waiting to be opened)");
  // two hours on: Sam's OS starts again with its clock moved on, and its first sweep wipes it
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(2 * 3600_000) });
  await until(() => item(sam, link, msg), (i) => i?.locked?.state === "expired", "the sweep to wipe it");
  assert.deepEqual(holding(sam.data, secret), [], "gone from Sam's disk");
  const open = await sam.api.post(`/os/api/messages/people/${link}/locked/${msg}/open`);
  assert.equal(open.status, 410);
  assert.equal(open.data.state, "expired");
  // back on the real clock (a call dated two hours ahead is one Robin's door refuses), the link still works
  await stop(sam.srv);
  sam.srv = await start(sam.box, sam.env);
  const m = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Back online?" })).data.item.id;
  await until(() => item(sam, link, m), (i) => !!i, "a message after the restart");
});

test("Sam takes Robin off: Robin's OS hears it sealed, and nothing more goes either way", async () => {
  assert.equal((await sam.api.del(`/os/api/messages/people/${link}`)).status, 200);
  assert.equal((await person(sam, link)).state, "removed");
  await until(() => person(robin, link), (p) => p?.state === "ended", "Robin's OS to hear it");
  await until(() => notes(robin), (n) => n.some((x) => x.title === "Sam removed you"), "Robin's notice");
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Hello?" })).status, 409);
  assert.equal((await sam.api.post(`/os/api/messages/people/${link}/text`, { text: "Hello?" })).status, 409);
  // the history stays readable on each OS until it's forgotten
  assert.ok((await thread(robin, link)).items.length > 3);
  assert.ok((await thread(sam, link)).items.length > 3);
});

test("box keys: a new one every 7 days, announced sealed; the old one still opens for 30 days; an invite runs out after a day", async () => {
  const ash = standIn("Ash");
  const { link: al, pin, hostBox: oldBox } = await linkedTo(robin, ash);
  const spare = decode((await robin.api.post("/os/api/messages/invites", { url: robin.box.base })).data.code); // never used
  let shift = 0;
  const later = async (days: number) => {
    // (as the OS's own test clock takes it: rounded up to whole seconds, so this side's calls are on the OS's clock)
    shift = Math.ceil((days * 86_400_000) / 1000) * 1000;
    await stop(robin.srv);
    robin.srv = await start(robin.box, { ...robin.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(shift) });
  };
  // (Ash's calls are signed on Robin's moved-on clock, as an OS on the same day would sign them)
  const as = { sign: ash.sign, link: al };
  const bo = standIn("Bo");
  const knock = () => call(robin.box.base, "/link", { sign: bo.sign, link: null }, { token: spare.token, card: bo.card, box: bo.boxKey }, { at: Date.now() + shift });
  // two days on: the invite ran out
  await later(2);
  const ran = await knock();
  assert.equal(ran.status, 410);
  assert.match(ran.data.error, /ran out/);
  // eight days on: Robin's OS starts again with its clock moved on, and its first sweep makes a new box key
  await later(8);
  const ident = await until(() => JSON.parse(readFileSync(join(robin.data, "messages", "identity.json"), "utf8")), (i) => i.boxes.length === 2, "a new box key");
  assert.equal(ident.boxes[0].id, oldBox.id);
  assert.ok(ident.boxes[0].retiredAt, "the old one is kept, marked replaced");
  const inbox = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 }, { at: Date.now() + shift });
  assert.equal(inbox.status, 200, JSON.stringify(inbox.data));
  const newBox = mc.boxKeyOf(inbox.data.box, pin);
  assert.ok(newBox && newBox.id !== oldBox.id, "every answer carries the new one, signed by the card key");
  const bodies = inbox.data.items.map((i: any) => JSON.parse(mc.open(mc.envelopeOf(i.env)!, (id) => (id === ash.boxKey.id ? ash.box : null), pin).body.toString("utf8")));
  assert.ok(bodies.some((b: any) => b.kind === "control" && b.what === "box" && b.box.id === newBox!.id), "and a sealed message says so");
  // something sealed to the old key before Ash's OS heard still opens
  const id = mc.newId();
  const body = Buffer.from(JSON.stringify({ v: 1, id, link: al, from: ash.fp, to: mc.fp(pin), n: 1, at: Date.now() + shift, kind: "text", text: "Sealed to your old key." }));
  const env = mc.seal({ id, link: al, body, sign: ash.sign, to: { id: oldBox.id, pub: oldBox.pub } });
  const sent = await call(robin.box.base, "/send", as, { box: ash.boxKey, envs: [env] }, { at: Date.now() + shift });
  assert.deepEqual(sent.data.results, [{ id, ok: true }]);
  assert.equal((await item(robin, al, id)).text, "Sealed to your old key.");
  // a week after it ran out, the invite is forgotten altogether
  assert.equal((await knock()).status, 401);
  // the old key's private half is kept 30 days after it was replaced, and not a moment past: a message sealed to it
  // opens just inside that, and just past it is refused, said back as sealed to a key this OS no longer has
  const replacedAt = ident.boxes[0].retiredAt as number; // (on Robin's moved-on clock)
  const sentOld = async (text: string, n: number) => {
    const mid = mc.newId(), at = Date.now() + shift;
    const b = Buffer.from(JSON.stringify({ v: 1, id: mid, link: al, from: ash.fp, to: mc.fp(pin), n, at, kind: "text", text }));
    const e = mc.seal({ id: mid, link: al, body: b, sign: ash.sign, to: { id: oldBox.id, pub: oldBox.pub } });
    return { id: mid, r: await call(robin.box.base, "/send", as, { box: ash.boxKey, envs: [e] }, { at }) };
  };
  await later((replacedAt + 29.9 * 86_400_000 - Date.now()) / 86_400_000);
  const inside = await sentOld("Day 29.9 after the change.", 2);
  assert.equal(inside.r.status, 200, JSON.stringify(inside.r.data));
  assert.deepEqual(inside.r.data.results, [{ id: inside.id, ok: true }], "29.9 days after it was replaced: it still opens");
  await later((replacedAt + 30.1 * 86_400_000 - Date.now()) / 86_400_000);
  const past = await sentOld("Day 30.1 after the change.", 3);
  assert.equal(past.r.status, 200, JSON.stringify(past.r.data));
  assert.deepEqual(past.r.data.results, [{ id: past.id, ok: false, why: "box" }], "30.1 days after: refused, and said why");
  const kept = JSON.parse(readFileSync(join(robin.data, "messages", "identity.json"), "utf8"));
  assert.ok(!kept.boxes.some((b: any) => b.id === oldBox.id), "and its private half is gone from the disk");
});
