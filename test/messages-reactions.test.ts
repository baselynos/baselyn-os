// Reactions on messages between two OSes (src/lib/reactions.ts, server/messages.ts reactTo and takeReaction): one emoji
// a side, sealed on the way, and offered only once the other OS has said it takes them.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { AGENT_KEY, start, stop } from "./helpers.ts";
import { createRelay } from "../server/message-relay.ts";
import { call, holding, item, linkedTo, listen, notes, outFile, person, sealFrom, side, standIn, thread, until, VIEWER, yesJoin, type Side } from "./messages-kit.ts";
import * as mc from "../server/messages-crypto.ts";
import { emojiName, emojiOf, MORE, QUICK } from "../src/lib/reactions.ts";

const base = "/os/api/messages", path = (link: string) => `${base}/people/${link}`;
async function fixture(t: TestContext, name: string, extra = {}) {
  const os = await side(name, extra);
  t.after(async () => { await stop(os.srv); rmSync(os.box.dir, { recursive: true, force: true }); });
  return os;
}
async function pair(t: TestContext) {
  const [a, b] = await Promise.all([fixture(t, "Dune", { BWOS_MESSAGES_LIVE_MAX: "3" }), fixture(t, "Ember")]);
  const code = (await a.api.post(base + "/invites", { url: a.box.base })).data.code;
  const link = (await b.api.post(base + "/join", yesJoin(code))).data.person.id as string;
  await a.api.post(path(link) + "/accept");
  for (const s of [a, b]) await until(() => person(s, link), (p) => p?.state === "active" && p.reacts, "both take reactions");
  return { a, b, link };
}
const send = async (s: Side, link: string, text: string) => (await s.api.post(path(link) + "/text", { text })).data.item;
const react = (s: Side, link: string, msg: string, emoji: unknown) => s.api.put(`${path(link)}/items/${msg}/reaction`, { emoji });
const shows = (s: Side, link: string, msg: string, want: object | undefined, what: string) =>
  until(() => item(s, link, msg), (i) => JSON.stringify(i?.reactions) === JSON.stringify(want), what);

test("an emoji, and only an emoji", () => {
  for (const e of [...QUICK, ...MORE.flatMap((g) => g.emoji.map(([x]) => x))]) {
    assert.equal(emojiOf(e), e, e);
    assert.notEqual(emojiName(e), "emoji", e);
  }
  assert.equal(new Set(MORE.flatMap((g) => g.emoji.map(([x]) => x))).size, MORE.flatMap((g) => g.emoji).length, "none twice");
  assert.equal(emojiOf("❤"), "❤️");
  for (const ok of ["👍🏽", "👨‍👩‍👧‍👦", "🏳️‍🌈", "🇲🇽", "1️⃣", "❤️‍🔥", "👩🏽‍🚀"]) assert.equal(emojiOf(ok), ok, ok);
  for (const no of ["", "ok", "👍👍", "👍 ", "a👍", "<b>", "7", "🇲", "\u200D", "\uFE0F", "👍\u200D", "🏴\u{E0067}\u{E0062}\u{E007F}", "👍\u{E0041}", "🔥\u200D🎉", "👨‍👨‍👨‍👨‍👨‍👨‍👨‍👨", null, 5, {}, ["👍"]])
    assert.equal(emojiOf(no), null, JSON.stringify(no));
});

test("put on, changed and taken off, both ways, on either side's messages; an old page and a wait for their OS too", async (t) => {
  const { a, b, link } = await pair(t);
  const row = await send(a, link, "Dock at six?");
  await until(() => item(b, link, row.id), Boolean, "delivered");
  const unread = (await person(b, link)).unread;
  assert.deepEqual((await react(b, link, row.id, "👍")).data.item.reactions, { mine: "👍" });
  await shows(a, link, row.id, { theirs: "👍" }, "theirs");
  await react(a, link, row.id, "😂"); // (his own message takes his own too)
  await shows(b, link, row.id, { mine: "👍", theirs: "😂" }, "both");
  await react(b, link, row.id, "❤️");
  await shows(a, link, row.id, { mine: "😂", theirs: "❤️" }, "changed");
  await react(b, link, row.id, null);
  await shows(a, link, row.id, { mine: "😂" }, "taken off");
  const queued = outFile(b, link)?.next;
  assert.equal((await react(b, link, row.id, null)).status, 200);
  assert.equal(outFile(b, link)?.next, queued, "nothing goes when nothing changes");
  // nothing of it counts as a message
  assert.equal((await person(b, link)).unread, unread);
  assert.equal((await person(a, link)).unread, 0);
  assert.equal((await person(a, link)).last, "Dock at six?");
  // one notice, to who wrote it, that never says which one
  const said = await notes(a);
  assert.deepEqual(said.filter((n) => /react/.test(n.title)).map((n) => [n.title, n.body]), [["Ember reacted to your message", ""]]);
  assert.deepEqual((await notes(b)).filter((n) => /react/.test(n.title)), []);
  // an older page (this side keeps three in the live file), while their OS is off
  for (let n = 0; n < 6; n++) await send(a, link, `More ${n}`);
  assert.ok(readdirSync(join(a.data, "messages")).some((f) => f.includes(".older-")));
  await until(() => thread(b, link), (p) => p.items.length === 7, "all there");
  await stop(a.srv);
  assert.equal((await react(b, link, row.id, "🔥")).status, 200);
  a.srv = await start(a.box, a.env);
  await shows(a, link, row.id, { mine: "😂", theirs: "🔥" }, "on an old page, after a while off");
});

test("only the signed-in owner, one real emoji, on a message that's here; taken back, it goes with its message", async (t) => {
  const { a, b, link } = await pair(t);
  const row = await send(a, link, "Harbor lights");
  await until(() => item(b, link, row.id), Boolean, "delivered");
  for (const headers of [{ cookie: "bwos=" + VIEWER }, { authorization: "Bearer " + AGENT_KEY }])
    assert.equal((await b.api.raw("PUT", `${path(link)}/items/${row.id}/reaction`, { emoji: "👍" }, headers)).status, 403);
  for (const bad of ["ok", "👍👍", "", undefined, 3]) assert.equal((await react(b, link, row.id, bad)).status, 400, String(bad));
  assert.equal((await react(b, link, mc.newId(), "👍")).status, 404);
  await react(b, link, row.id, "👍");
  await react(a, link, row.id, "❓");
  await shows(b, link, row.id, { mine: "👍", theirs: "❓" }, "both");
  await a.api.post(`${path(link)}/items/${row.id}/undo`, { operation: randomUUID() });
  for (const s of [a, b]) {
    await until(() => item(s, link, row.id), (i) => i?.removed && !i.reactions, "gone with its message");
    assert.equal((await react(s, link, row.id, "👍")).status, 404);
    assert.ok(!readFileSync(join(s.data, "messages", `thread-${link}.json`), "utf8").includes("👍"));
  }
});

test("an OS from before: nothing offered, nothing sent, until it says it takes them; late and repeated ones change nothing", async (t) => {
  const os = await fixture(t, "Slate"), peer = standIn("Finch"), { link, pin, hostBox } = await linkedTo(os, peer), who = { link, sign: peer.sign };
  const inbox = (args = {}) => call(os.box.base, "/inbox", who, args);
  // (each is made when its counter says, a second apart: 10 is now)
  const start0 = Date.now(), seal = (n: number, fields: object, at = start0 + (n - 16) * 1000) => sealFrom(peer, { link, toFp: mc.fp(pin), toBox: hostBox, n, fields: fields as any, id: mc.newId(), at });
  const post = async (...envs: mc.Envelope[]) => (await call(os.box.base, "/send", who, { envs })).data.results as { ok: boolean }[];
  await inbox({ undo: 1, albums: 1 });
  const row = await send(os, link, "Quiet morning");
  assert.equal((await person(os, link)).reacts, undefined);
  const refused = await react(os, link, row.id, "👍");
  assert.deepEqual([refused.status, refused.data.error], [409, "Finch's OS can't show reactions yet."]);
  assert.ok(!outFile(os, link).items.some((o: any) => o.kind === "control"));
  // it was updated
  await inbox({ undo: 1, albums: 1, reacts: 1 });
  assert.equal((await person(os, link)).reacts, true);
  await react(os, link, row.id, "👍");
  const got = (await inbox({ reacts: 1 })).data;
  assert.equal(got.reacts, 1);
  const sent = got.items.map((x: any) => JSON.parse(mc.open(x.env, () => peer.box, pin).body.toString())).find((m: any) => m.what === "react");
  assert.deepEqual([sent.kind, sent.msg, sent.emoji], ["control", row.id, "👍"]);
  assert.deepEqual(holding(join(os.data, "messages"), `"emoji"`), [], "sealed in the queue");
  const mark = (n: number, emoji: unknown, msg = row.id, at?: number) => seal(n, { kind: "control", what: "react", msg, emoji }, at);
  const ten = mark(10, "🎉");
  assert.deepEqual((await post(ten, ten, mark(9, "👎"))).map((r) => r.ok), [true, true, true]);
  assert.deepEqual((await item(os, link, row.id)).reactions, { mine: "👍", theirs: "🎉" });
  assert.deepEqual((await post(mark(11, "hello"), mark(12, "👍👍"), mark(13, 4), mark(14, "👍", "../x"))).map((r) => r.ok), [false, false, false, false]);
  assert.deepEqual((await post(mark(15, "👍", mc.newId()))).map((r) => r.ok), [true], "for a message that isn't here: let go");
  assert.deepEqual((await post(mark(16, ""))).map((r) => r.ok), [true]);
  assert.deepEqual((await item(os, link, row.id)).reactions, { mine: "👍" });
  assert.deepEqual((await post(mark(8, "👎"))).map((r) => r.ok), [true]);
  assert.deepEqual((await item(os, link, row.id)).reactions, { mine: "👍" }, "taken off stays off for a late one");
  // their OS came back from a backup: its counter starts behind, its clock doesn't, and what it says counts
  assert.deepEqual((await post(mark(5, "🎂", row.id, start0 + 2000))).map((r) => r.ok), [true]);
  assert.deepEqual((await item(os, link, row.id)).reactions, { mine: "👍", theirs: "🎂" });
  // the owner's one notice for a message is for good, through taking off and putting on
  const kept = JSON.parse(readFileSync(join(os.data, "messages", `thread-${link}.json`), "utf8")).items.find((i: any) => i.id === row.id);
  assert.equal(kept.react.told, true);
  assert.equal((await notes(os)).filter((n) => /react/.test(n.title)).length, 1);
  // and each change is counted, for a phone with older pages open
  assert.equal((await person(os, link)).reactRevision, 4);
  // it went back to an older version: nothing is offered again, and what's there stays
  await inbox({ undo: 1, albums: 1 });
  assert.equal((await person(os, link)).reacts, undefined);
  assert.deepEqual((await item(os, link, row.id)).reactions, { mine: "👍", theirs: "🎂" });
});

test("through the online mailbox too, once their OS has said it takes them", async (t) => {
  const mail = createRelay(":memory:"), origin = "http://127.0.0.1:" + await listen(mail);
  t.after(() => { mail.closeAllConnections(); mail.close(); });
  const os = await fixture(t, "Robin", { BWOS_MESSAGES_RELAY: origin, BWOS_MESSAGES_POLL_MS: "500" }), peer = standIn("Cedar");
  const prefs = { mode: "public", presence: false, lastSeen: false };
  await os.api.put(base + "/network", { ...prefs, handle: "robin" });
  const relay = async (op: string, p: unknown) => {
    const path = "/v1/" + op, body = Buffer.from(JSON.stringify(p)), at = Date.now(), nonce = mc.newId();
    const sig = mc.signDoor(peer.sign, { method: "POST", path, at, nonce, body, link: peer.sign.pub });
    const r = await fetch(origin + path, { method: "POST", headers: { "x-sign": peer.sign.pub, "x-at": String(at), "x-nonce": nonce, "x-signature": sig }, body });
    assert.equal(r.status, 200);
    return await r.json() as any;
  };
  await relay("profile", { ...prefs, handle: "cedar", card: peer.card, box: peer.boxKey });
  const [found] = (await os.api.post(base + "/search", { query: "cedar" })).data.people;
  const link = (await os.api.post(base + "/connect", found)).data.id as string;
  const sync = (send: mc.Envelope[]) => relay("sync", { send, box: peer.boxKey, active: false, ack: [], decisions: [{ id: link, state: "active" }] });
  const [contact] = (await sync([])).links;
  const seal = (n: number, fields: object) => sealFrom(peer, { link, toFp: mc.fp(contact.card.sign), toBox: contact.box, n, fields: fields as any });
  const mailed = async () => (await sync([])).mail.map((r: any) => JSON.parse(mc.open(r.env, () => peer.box, contact.card.sign).body.toString()));
  const said = (on: object) => ({ kind: "control", what: "receipts", on: true, albums: 1, undo: 1, ...on });
  await sync([seal(2, said({}))]);
  await until(() => person(os, link), (p) => !!p?.undo, "an OS from before");
  const row = await send(os, link, "Low tide at five");
  assert.equal((await react(os, link, row.id, "👍")).status, 409);
  await sync([seal(3, said({ reacts: 1 }))]);
  await until(() => person(os, link), (p) => !!p?.reacts, "now it takes them");
  await react(os, link, row.id, "👍");
  const got = await until(mailed, (all) => all.some((m: any) => m.what === "react"), "theirs to read");
  assert.ok(got.some((m: any) => m.what === "receipts" && m.reacts === 1), "this OS says it takes them");
  assert.deepEqual(got.filter((m: any) => m.what === "react").map((m: any) => [m.msg, m.emoji]), [[row.id, "👍"]]);
  await sync([seal(4, { kind: "control", what: "react", msg: row.id, emoji: "🎉" })]);
  await shows(os, link, row.id, { mine: "👍", theirs: "🎉" }, "both");
});

test("a real OS from before still talks with this one, and nothing is offered", { skip: !process.env.BWOS_BEFORE_REACTIONS }, async (t) => {
  const a = await fixture(t, "Dune"), b = await fixture(t, "Ember");
  await stop(b.srv);
  b.srv = await start(b.box, b.env, process.env.BWOS_BEFORE_REACTIONS);
  const code = (await a.api.post(base + "/invites", { url: a.box.base })).data.code;
  const link = (await b.api.post(base + "/join", yesJoin(code))).data.person.id as string;
  await a.api.post(path(link) + "/accept");
  for (const s of [a, b]) await until(() => person(s, link), (p) => p?.state === "active" && !!p.undo, "connected");
  const ours = await send(a, link, "From the new one"), theirs = await send(b, link, "From the old one");
  await until(() => item(b, link, ours.id), Boolean, "the old one reads it");
  await until(() => item(a, link, theirs.id), Boolean, "the new one reads it");
  assert.equal((await person(a, link)).reacts, undefined);
  assert.equal((await react(a, link, theirs.id, "👍")).status, 409);
  await until(() => item(a, link, ours.id), (i) => i?.out?.state === "delivered", "nothing is stuck");
});
