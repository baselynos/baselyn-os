// Messages' door (server/messages.ts, docs/MESSAGES.md "The door"): what another OS may do there, proved with stand-ins
// in this process. Every call after the first knock is signed by the caller's pinned card key, and every answer that
// changes anything is signed by the host's; a copied request, a copied key or an answer nobody signed does nothing.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as mc from "../server/messages-crypto.ts";
import { start, stop } from "./helpers.ts";
import {
  DOOR, call, decode, encode, fakeHost, item, linkedTo, linksFile, notes, outFile, person, replay, sealFrom, side, sleep, standIn, thread,
  until,
  type Called, type Knock, type Say, type Side, type StandIn, yesTo, yesJoin
} from "./messages-kit.ts";

let robin: Side, sam: Side;
before(async () => {
  [robin, sam] = await Promise.all([
    side("Robin", { BWOS_MESSAGES_HELD_PER_ADDRESS: "2" }),
    side("Sam", { BWOS_MESSAGES_AWAY_MS: "800" }),
  ]);
});
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

const XFF = (ip: string) => ({ "x-forwarded-for": ip });

test("A1: a copied key, a copied request or another key's signature does nothing at the door", async () => {
  const kit = standIn("Kit");
  const { link, pin, made } = await linkedTo(robin, kit);
  const hi = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Hi Kit." })).data.item.id as string;
  const waiting = () => (outFile(robin, link)?.items ?? []).some((o: any) => o.msg === hi);
  assert.ok(waiting(), "(Robin's message waits for Kit's OS)");

  // whatever the first knock handed over, used as a bearer key with no signature, opens nothing
  const old = made.data.key ?? `bwl_${randomBytes(32).toString("hex")}`;
  for (const path of ["/ack", "/inbox"]) {
    const r = await fetch(`${robin.box.base}${DOOR}${path}`, { method: "POST", headers: { authorization: `Bearer ${old}`, "content-type": "application/json", "x-bwos-link": link }, body: JSON.stringify({ upTo: 999, after: 999 }) });
    assert.equal(r.status, 401, `${path} with a bearer key alone`);
  }
  assert.ok(waiting(), "a bearer key acknowledged nothing");
  assert.equal(made.data.key, undefined, "and the first knock hands over no key at all");

  // the right link, signed by any other key
  const forged = await call(robin.box.base, "/ack", { sign: mc.signPair(), link }, { upTo: 999 });
  assert.equal(forged.status, 401);
  assert.ok(waiting(), "another key's signature acknowledged nothing");

  // a real call, copied off the wire: once is all it does; with another body it does nothing
  const real = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(real.status, 200, JSON.stringify(real.data));
  assert.ok(real.signedBy(pin), "the answer is signed by Robin's card key");
  assert.ok(real.data.items.some((i: any) => i.env.id === hi));
  assert.equal((await replay(robin.box.base, real)).status, 401, "the same call again (its nonce is spent)");
  const tweaked = await replay(robin.box.base, real, { body: Buffer.from(JSON.stringify({ after: 999, wait: 0 })), headers: { "x-bwos-nonce": mc.newId(16) } });
  assert.equal(tweaked.status, 401, "its signature on another body");
  assert.ok(waiting(), "still waiting: nothing was acknowledged by any of it");
  const stale = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 }, { at: Date.now() - 20 * 60_000 });
  assert.equal(stale.status, 401, "a call signed twenty minutes ago");

  // a bwl_ bearer is just a bearer key now: the rest of the OS treats it like any other unknown key
  for (const path of ["/os/api/health", "/os/api/messages"]) {
    const a = await fetch(robin.box.base + path, { headers: { authorization: `Bearer bwl_${"a".repeat(64)}` } });
    const b = await fetch(robin.box.base + path, { headers: { authorization: `Bearer nope_${"a".repeat(64)}` } });
    assert.equal(a.status, b.status, path);
    assert.ok(!(await a.text()).includes("Messages link key"), path);
  }
});

test("A3: plain http only on the owner's own network; anything on the internet must be https", async () => {
  const no = await robin.api.post("/os/api/messages/invites", { url: "http://203.0.113.5:3000" });
  assert.equal(no.status, 400);
  assert.match(no.data.error, /https:\/\//);
  for (const url of ["http://192.168.50.13:3000", "http://100.101.102.103:3000", "http://robin-os.tail1234.ts.net", "https://robin.example"]) {
    const ok = await robin.api.post("/os/api/messages/invites", { url });
    assert.equal(ok.status, 200, `${url}: ${JSON.stringify(ok.data)}`);
    await robin.api.del(`/os/api/messages/invites/${ok.data.invite.id}`);
  }
  const host = standIn("Max");
  const code = encode({ v: 1, url: "http://203.0.113.5", token: mc.b64u(randomBytes(32)), card: host.card });
  const joined = await sam.api.post("/os/api/messages/join", { code, local: yesTo(code) });
  assert.equal(joined.status, 400);
  assert.match(joined.data.error, /https:\/\//);
});

test("A4: an acknowledgment counts only for what the door actually handed over", async () => {
  const kit = standIn("Ira");
  const { link } = await linkedTo(robin, kit);
  const first = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "One." })).data.item.id;
  const got = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(got.status, 200);
  const offered = got.data.items.at(-1).seq as number;
  assert.ok(got.data.items.some((i: any) => i.env.id === first));
  const second = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Two, not handed over yet." })).data.item.id;
  // a place in the queue it was handed over in counts for what was handed over: the first, not the second
  const ack = await call(robin.box.base, "/ack", { sign: kit.sign, link }, { q: got.data.q, upTo: offered });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  const left = (outFile(robin, link)?.items ?? []).map((o: any) => o.msg);
  assert.ok(!left.includes(first), "what was handed over is taken");
  assert.ok(left.includes(second), "what wasn't handed over yet stays");
  // a place past anything handed over takes nothing (to this OS it means it went back to an older copy of its data)
  const past = await call(robin.box.base, "/ack", { sign: kit.sign, link }, { q: got.data.q, upTo: offered + 50 });
  assert.equal(past.status, 200, JSON.stringify(past.data));
  assert.ok((outFile(robin, link)?.items ?? []).some((o: any) => o.msg === second), "whatever the acknowledgment says");
  // asking for what's after a place past it is no proof either
  await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { q: got.data.q, after: offered + 50, wait: 0 });
  assert.ok((outFile(robin, link)?.items ?? []).some((o: any) => o.msg === second));
  assert.equal((await item(robin, link, second)).out.state, "queued");
});

test("A5: the first knock can be tried again by the same card; the token is spent for any other", async () => {
  const kit = standIn("Jo"), other = standIn("Mallory");
  const raw = decode((await robin.api.post("/os/api/messages/invites", { url: robin.box.base })).data.code);
  const knock = (who: typeof kit) => call(robin.box.base, "/link", { sign: who.sign, link: null }, { token: raw.token, card: who.card, box: who.boxKey });
  const a = await knock(kit);
  assert.equal(a.status, 200, JSON.stringify(a.data));
  const b = await knock(kit);
  assert.equal(b.status, 200, `the same card again, its answer lost: ${JSON.stringify(b.data)}`);
  assert.equal(b.data.link, a.data.link, "the same answer");
  assert.ok(b.signedBy(raw.card.sign));
  const c = await knock(other);
  assert.equal(c.status, 410);
  assert.match(c.data.error, /already used/);
  // before the yes the caller can only ask whether there's an answer: a send is turned away before its body is read
  const link = a.data.link as string;
  const early = await call(robin.box.base, "/send", { sign: kit.sign, link }, { envs: [] });
  assert.equal(early.status, 401);
  assert.equal(early.signed, false);
  const asked = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(asked.data.state, "waiting");
  // a no ends it, and the door says so, signed
  assert.equal((await robin.api.post(`/os/api/messages/people/${link}/refuse`)).status, 200);
  const no = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(no.status, 410);
  assert.equal(no.data.state, "refused");
  assert.ok(no.signedBy(raw.card.sign));
  // and a knock signed by a key that isn't the card's own is refused
  const wrong = await call(robin.box.base, "/link", { sign: mc.signPair(), link: null }, { token: raw.token, card: kit.card, box: kit.boxKey });
  assert.equal(wrong.status, 401);
});

test("A6: someone else's wrong tries never lock out a caller whose calls are signed", async () => {
  const kit = standIn("Pat");
  const { link } = await linkedTo(robin, kit);
  const from = XFF("198.51.100.9");
  for (let i = 0; i < 10; i++) {
    const r = await call(robin.box.base, "/inbox", { sign: mc.signPair(), link: mc.newId() }, { after: 0, wait: 0 }, { headers: from });
    assert.equal(r.status, 401);
  }
  assert.equal((await call(robin.box.base, "/inbox", { sign: mc.signPair(), link: mc.newId() }, { after: 0, wait: 0 }, { headers: from })).status, 429, "that address is locked out for wrong tries");
  const good = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 }, { headers: from });
  assert.equal(good.status, 200, `a signed call from the same address still goes: ${JSON.stringify(good.data)}`);
  // malformed JSON with a good signature counts as a wrong try too, and changes nothing
  const junk = await call(robin.box.base, "/ack", { sign: kit.sign, link }, null, { raw: "{not json", headers: XFF("198.51.100.30") });
  assert.equal(junk.status, 400);
});

test("A7: one held request per link (a new one answers the old), and only so many held from one address", async () => {
  const from = XFF("198.51.100.20");
  const a = standIn("Ann"), b = standIn("Bea"), c = standIn("Cy");
  const [la, lb, lc] = [await linkedTo(robin, a), await linkedTo(robin, b), await linkedTo(robin, c)];
  // drain what's there so the next ones hold (a call is held only with its place in the host's queue)
  const q: Record<string, string> = {};
  for (const [kit, l] of [[a, la], [b, lb], [c, lc]] as const) q[l.link] = (await call(robin.box.base, "/inbox", { sign: kit.sign, link: l.link }, { after: 0, wait: 0 }, { headers: from })).data.q;
  const t0 = Date.now();
  let firstAt = 0;
  const first = call(robin.box.base, "/inbox", { sign: a.sign, link: la.link }, { q: q[la.link], after: 0, wait: 20 }, { headers: from }).then((r) => { firstAt = Date.now(); return r; });
  await sleep(600);
  assert.equal(firstAt, 0, "(the first one is held)");
  const second = call(robin.box.base, "/inbox", { sign: a.sign, link: la.link }, { q: q[la.link], after: 0, wait: 20 }, { headers: from });
  assert.equal((await first).status, 200);
  assert.ok(Date.now() - t0 < 5000, "the new held request answered the old one at once");
  const heldB = call(robin.box.base, "/inbox", { sign: b.sign, link: lb.link }, { q: q[lb.link], after: 0, wait: 20 }, { headers: from });
  await sleep(300);
  const t1 = Date.now();
  const third = await call(robin.box.base, "/inbox", { sign: c.sign, link: lc.link }, { q: q[lc.link], after: 0, wait: 20 }, { headers: from });
  assert.equal(third.status, 200);
  assert.ok(Date.now() - t1 < 5000, `a third held from the same address answers at once (${Date.now() - t1} ms)`);
  await robin.api.post(`/os/api/messages/people/${la.link}/text`, { text: "wake" });
  await robin.api.post(`/os/api/messages/people/${lb.link}/text`, { text: "wake" });
  await Promise.all([second, heldB]);
});

// ── the caller's side: a stand-in host whose answers are signed, unsigned or signed by another key ──
/** Sam linked to a stand-in host that answers as `on` says (given the link's id and what the stand-in learned from the
 *  knock: Sam's card key and box key). */
type Learned = { lk: string; state: { samSign: string; samBox: mc.BoxKey | null } };
async function joined(host: StandIn, on: (k: Knock, say: Say, l: Learned) => void | Promise<void>) {
  const lk = mc.newId();
  const learned: Learned = { lk, state: { samSign: "", samBox: null } };
  const fake = await fakeHost(host, (k, say) => (k.path === "/link" ? say(200, { state: "waiting", link: lk }) : on(k, say, learned)));
  learned.state = fake.state;
  const j = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: host.card })));
  assert.equal(j.status, 200, JSON.stringify(j.data));
  return { lk, fake };
}
const Q = mc.newId(12);

test("A2: only a signed answer changes anything; another key is shown to the owner, who decides", async () => {
  const host = standIn("Max"), impostor = standIn("Max");
  let mode: "waiting" | "active" | "unsigned410" | "otherKey" = "waiting";
  const { lk, fake } = await joined(host, (k, say) => {
    if (mode === "waiting") return say(200, { state: "waiting", items: [] }, { delay: 200 });
    if (mode === "active") return say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }, { delay: 200 });
    if (mode === "unsigned410") return say(410, { state: "ended" }, { unsigned: true });
    return say(410, { state: "ended" }, { by: impostor });
  });
  try {
    mode = "active";
    await until(() => person(sam, lk), (p) => p?.state === "active", "Sam to hear the yes");
    // an unsigned "removed": nothing changes; the screen says their OS can't be reached
    mode = "unsigned410";
    await until(() => person(sam, lk), (p) => p?.away !== null && p?.away !== undefined, "Sam to show Max can't be reached");
    assert.equal((await person(sam, lk)).state, "active");
    // signed by another key: shown, never acted on
    mode = "otherKey";
    await until(() => person(sam, lk), (p) => !!p?.mismatch, "Sam to show the other key");
    assert.equal((await person(sam, lk)).state, "active", "a different key doesn't stop it by itself");
    const priorQueue = outFile(sam, lk);
    const send = await sam.api.post(`/os/api/messages/people/${lk}/text-once`, { text: "An identity check sample", operation: randomUUID() });
    assert.deepEqual(send.data, { status: "refused", reason: "identity" });
    assert.deepEqual(outFile(sam, lk), priorQueue, "the refusal kept the pinned queue untouched");
    await until(() => notes(sam), (n) => n.some((x) => x.title === "Max's OS answered with a different key"), "a notice");
    assert.equal((await sam.api.post(`/os/api/messages/people/${lk}/key-changed`, {})).status, 400, "only with a deliberate yes");
    const stopped = await sam.api.post(`/os/api/messages/people/${lk}/key-changed`, { confirm: true });
    assert.equal(stopped.status, 200, JSON.stringify(stopped.data));
    assert.equal((await person(sam, lk)).state, "keyChanged");
  } finally { fake.close(); }
});

test("A2: a signed answer that the link is over ends it", async () => {
  const host = standIn("Nia");
  let over = false;
  const { lk, fake } = await joined(host, (_k, say) => (over ? say(410, { state: "ended" }) : say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }, { delay: 200 })));
  try {
    await until(() => person(sam, lk), (p) => p?.state === "active", "active");
    over = true;
    await until(() => person(sam, lk), (p) => p?.state === "ended", "a signed end to end it");
  } finally { fake.close(); }
});

// ── round 2 ──
test("round 2 A1: an answer counts only for the call it answers, even one with the same nonce", async () => {
  const host = standIn("Lia"), noteId = mc.newId();
  let mode: "active" | "otherCall" | "otherCaller" | "over" = "active", inboxes = 0, served = false;
  const { lk, fake } = await joined(host, (k, say, l) => {
    if (k.path === "/send") return say(503, { state: "error" }, { unsigned: true }); // (Sam's text stays waiting)
    if (k.path !== "/inbox") return say(200, { state: "active", q: Q, floor: 0 });
    inboxes++;
    if (mode === "active" && !served && l.state.samBox) {
      served = true;
      const env = sealFrom(host, { link: l.lk, toFp: mc.fp(l.state.samSign), toBox: l.state.samBox, n: 1, id: noteId, fields: { kind: "locked", label: "Wi-Fi", secret: "made-up-value-1", opens: 1, expiresAt: Date.now() + 3_600_000 } });
      return say(200, { state: "active", q: Q, items: [{ seq: 1, env }], floor: 0, top: 1 });
    }
    if (mode === "active") return say(200, { state: "active", q: Q, items: [], floor: 1, top: 1 }, { delay: 200 });
    // a genuine "ended", signed by the host's own key and carrying this call's own nonce, but made for another call
    if (mode === "otherCall") return say(410, { state: "ended" }, { call: (c) => ({ ...c, path: `${DOOR}/remove`, body: Buffer.from("{}") }) });
    if (mode === "otherCaller") return say(410, { state: "ended" }, { call: (c) => ({ ...c, link: mc.newId() }) });
    return say(410, { state: "ended" });
  });
  try {
    await until(() => person(sam, lk), (p) => p?.state === "active", "active");
    await until(() => thread(sam, lk), (t) => t.items.some((i: any) => i.id === noteId), "the locked note to arrive");
    const text = (await sam.api.post(`/os/api/messages/people/${lk}/text`, { text: "Still here?" })).data.item.id;
    const waits = () => (outFile(sam, lk)?.items ?? []).some((o: any) => o.msg === text);
    assert.ok(waits(), "(Sam's text waits for Lia's OS)");
    for (const m of ["otherCall", "otherCaller"] as const) {
      mode = m;
      const at = inboxes;
      await until(() => inboxes, (n) => n >= at + 3, `three inbox calls answered (${m})`);
      assert.equal((await person(sam, lk)).state, "active", `${m}: an answer made for another call ends nothing`);
      assert.ok(waits(), `${m}: what waited still waits`);
      assert.equal((await item(sam, lk, noteId)).locked.state, "sealed", `${m}: the locked note that came in is still there`);
    }
    // the same answer made for this very call does end it, and only then is anything wiped
    mode = "over";
    await until(() => person(sam, lk), (p) => p?.state === "ended", "a signed end, bound to its call");
    assert.ok(!waits(), "what waited is wiped now");
    assert.equal((await item(sam, lk, noteId)).locked.state, "gone");
  } finally { fake.close(); }
});

test("round 2 A2: before a call is proved, the door says one plain thing, unsigned, and counts it", async () => {
  const kit = standIn("Gus");
  const { link, pin } = await linkedTo(robin, kit);
  const from = XFF("198.51.100.41");
  const real = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 }, { headers: from });
  assert.equal(real.status, 200);
  const raw = decode((await robin.api.post("/os/api/messages/invites", { url: robin.box.base })).data.code);
  const wrongs: [string, () => Promise<Called>][] = [
    ["no signature at all", async () => {
      const r = await fetch(`${robin.box.base}${DOOR}/inbox`, { method: "POST", headers: { "content-type": "application/json", "x-bwos-link": link, ...from }, body: "{}" });
      const body = Buffer.from(await r.arrayBuffer());
      return { status: r.status, data: JSON.parse(body.toString()), raw: body, nonce: "", signed: r.headers.has("x-bwos-sig"), sent: null as any, signedBy: () => false };
    }],
    ["a link this OS doesn't know", () => call(robin.box.base, "/inbox", { sign: kit.sign, link: mc.newId() }, { after: 0, wait: 0 }, { headers: from })],
    ["a time 20 minutes off", () => call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 }, { at: Date.now() - 20 * 60_000, headers: from })],
    ["a call sent again", () => replay(robin.box.base, real)],
    ["another key's signature", () => call(robin.box.base, "/ack", { sign: mc.signPair(), link }, { upTo: 1 }, { headers: from })],
    ["a stopped-looking send from another key", () => call(robin.box.base, "/send", { sign: mc.signPair(), link }, { envs: [] }, { headers: from })],
    ["a first knock whose card didn't sign it", () => call(robin.box.base, "/link", { sign: mc.signPair(), link: null }, { token: raw.token, card: kit.card, box: kit.boxKey }, { headers: from })],
  ];
  const seen = new Set<string>();
  for (const [what, make] of wrongs) {
    const r = await make();
    assert.equal(r.status, 401, `${what}: ${JSON.stringify(r.data)}`);
    assert.equal(r.signed, false, `${what}: not signed`);
    seen.add(JSON.stringify(r.data));
  }
  assert.equal(seen.size, 1, `the same plain answer whatever was wrong: ${[...seen].join(" | ")}`);
  assert.ok(!/link|clock|used|signed by/i.test([...seen][0]), "and it names nothing");
  // they count as wrong tries: three more and that address waits
  for (let i = 0; i < 3; i++) await call(robin.box.base, "/inbox", { sign: kit.sign, link: mc.newId() }, { after: 0, wait: 0 }, { headers: from });
  const out = await call(robin.box.base, "/inbox", { sign: kit.sign, link: mc.newId() }, { after: 0, wait: 0 }, { headers: from });
  assert.equal(out.status, 429);
  assert.equal(out.signed, false);
  // a proved call from there still goes, and its answer is signed, bound to it
  const good = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 }, { headers: from });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.ok(good.signedBy(pin));
  // once proved, a stopped link is told so, signed
  assert.equal((await robin.api.del(`/os/api/messages/people/${link}`)).status, 200);
  const told = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(told.status, 410);
  assert.ok(told.signedBy(pin), "a proved call's answer is signed");
});

test("round 2 A7: at the cap, a link's new held request takes its own old one's place", async () => {
  const from = XFF("198.51.100.44");
  const a = standIn("Ari"), b = standIn("Bo");
  const [la, lb] = [await linkedTo(robin, a), await linkedTo(robin, b)];
  const q: Record<string, string> = {};
  for (const [kit, l] of [[a, la], [b, lb]] as const) q[l.link] = (await call(robin.box.base, "/inbox", { sign: kit.sign, link: l.link }, { after: 0, wait: 0 }, { headers: from })).data.q;
  // two held from one address: that address's cap (2 in this test)
  let oldAt = 0, newAt = 0;
  const oldA = call(robin.box.base, "/inbox", { sign: a.sign, link: la.link }, { q: q[la.link], after: 0, wait: 20 }, { headers: from }).then((r) => { oldAt = Date.now(); return r; });
  const heldB = call(robin.box.base, "/inbox", { sign: b.sign, link: lb.link }, { q: q[lb.link], after: 0, wait: 20 }, { headers: from });
  await sleep(500);
  assert.equal(oldAt, 0, "(both held)");
  const t0 = Date.now();
  const newA = call(robin.box.base, "/inbox", { sign: a.sign, link: la.link }, { q: q[la.link], after: 0, wait: 20 }, { headers: from }).then((r) => { newAt = Date.now(); return r; });
  assert.equal((await oldA).status, 200);
  assert.ok(oldAt - t0 < 3000, "the old one is answered at once");
  await sleep(1500);
  assert.equal(newAt, 0, "and the new one is held in its place, not turned away for the old one's slot");
  await robin.api.post(`/os/api/messages/people/${la.link}/text`, { text: "wake" });
  await robin.api.post(`/os/api/messages/people/${lb.link}/text`, { text: "wake" });
  const got = await newA;
  assert.equal(got.status, 200);
  assert.ok(got.data.items.length >= 1, "it answers with what came");
  await heldB;
});

test("round 2 A5: a call made before a restart is refused after it", async () => {
  const kit = standIn("Cal");
  const { link } = await linkedTo(robin, kit);
  const real = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(real.status, 200);
  assert.equal((await replay(robin.box.base, real)).status, 401, "(spent before the restart)");
  const t0 = Date.now();
  await stop(robin.srv);
  robin.srv = await start(robin.box, robin.env);
  const again = await replay(robin.box.base, real);
  assert.equal(again.status, 401, `the same call after a restart ${Date.now() - t0} ms later: ${JSON.stringify(again.data)}`);
  assert.equal(again.signed, false);
  // a new call goes
  assert.equal((await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 })).status, 200);
});

test("round 2 A3: \"unknown link\", even signed and bound, wipes nothing: the screen says it can't confirm the link, and it tries again", async () => {
  const host = standIn("Rae"), noteId = mc.newId();
  let mode: "active" | "unknown" = "active", inboxes = 0, served = false;
  const { lk, fake } = await joined(host, (k, say, l) => {
    if (k.path === "/send") return say(503, { state: "error" }, { unsigned: true });
    if (k.path !== "/inbox") return say(200, { state: "active", q: Q, floor: 0 });
    inboxes++;
    if (mode === "unknown") return say(401, { state: "unknown", error: "This OS doesn't know that link." });
    if (!served && l.state.samBox) {
      served = true;
      const env = sealFrom(host, { link: l.lk, toFp: mc.fp(l.state.samSign), toBox: l.state.samBox, n: 1, id: noteId, fields: { kind: "locked", label: "Alarm code", secret: "made-up-4321", opens: 1, expiresAt: Date.now() + 3_600_000 } });
      return say(200, { state: "active", q: Q, items: [{ seq: 1, env }], floor: 0, top: 1 });
    }
    return say(200, { state: "active", q: Q, items: [], floor: 1, top: 1 }, { delay: 200 });
  });
  try {
    await until(() => thread(sam, lk), (t) => t.items.some((i: any) => i.id === noteId), "the locked note to arrive");
    const text = (await sam.api.post(`/os/api/messages/people/${lk}/text`, { text: "Did that go through?" })).data.item.id;
    const waits = () => (outFile(sam, lk)?.items ?? []).some((o: any) => o.msg === text);
    mode = "unknown";
    const p = await until(() => person(sam, lk), (x) => !!x?.unconfirmed, "Sam's screen to say it can't confirm the link");
    assert.equal(p.state, "active", "the link isn't ended by it");
    const at = inboxes;
    await until(() => inboxes, (n) => n >= at + 2, "Sam's OS to try again");
    assert.ok(waits(), "what waited still waits");
    assert.equal((await item(sam, lk, noteId)).locked.state, "sealed", "the locked note that came in is still there");
    assert.equal((await person(sam, lk)).state, "active");
    // the host knows it again: back to normal
    mode = "active";
    await until(() => person(sam, lk), (x) => x?.unconfirmed === null, "the screen to stop saying so");
  } finally { fake.close(); }
});

test("round 2 A6: a knock still waiting for a yes is withdrawn only by the card key that made it", async () => {
  const kit = standIn("Wes");
  const { link } = await linkedTo(robin, kit, { accept: false });
  assert.equal((await person(robin, link)).state, "asked");
  // another key naming the same link: the one plain refusal, and the knock stays
  const other = await call(robin.box.base, "/remove", { sign: mc.signPair(), link }, { n: 1 }, { headers: XFF("198.51.100.66") });
  assert.equal(other.status, 401);
  assert.equal(other.signed, false);
  assert.equal((await person(robin, link)).state, "asked");
  // the key that knocked: withdrawn, signed
  const own = await call(robin.box.base, "/remove", { sign: kit.sign, link }, { n: 1 }, { headers: XFF("198.51.100.67") });
  assert.equal(own.status, 200, JSON.stringify(own.data));
  assert.equal(own.data.state, "ended");
  assert.equal((await person(robin, link)).state, "ended");
});

test("round 2 A3: a host that forgot someone still says, signed, that the link ended (never that it doesn't know it)", async () => {
  const kit = standIn("Dee");
  const { link, pin } = await linkedTo(robin, kit);
  assert.equal((await robin.api.del(`/os/api/messages/people/${link}?forget=1`)).status, 200);
  assert.equal((await person(robin, link)), undefined, "(forgotten: not on Robin's screen)");
  const r = await call(robin.box.base, "/inbox", { sign: kit.sign, link }, { after: 0, wait: 0 });
  assert.equal(r.status, 410, JSON.stringify(r.data));
  assert.equal(r.data.state, "ended");
  assert.ok(r.signedBy(pin), "signed, bound to the call");
  // and what's kept for that is only the card key and the link's id: no name
  const kept = linksFile(robin).links.find((l: any) => l.id === link);
  assert.ok(kept?.forgotten);
  assert.equal(kept.name, "");
  assert.deepEqual(kept.boxes, []);
});

test("round 2 A4: a removal is done only when the host says, bound to it, that the link ended; errors and forgetting don't count", async () => {
  const host = standIn("Uli");
  const answers: (() => [number, Record<string, unknown>])[] = [
    () => [503, { state: "error", error: "Messages couldn't be saved on your OS just now." }],
    () => [429, { state: "busy", error: "That's a lot at once." }],
    () => [401, { state: "denied", error: "That request isn't one this OS can use." }],
  ];
  const removes: any[] = [];
  let tries = 0, letEnd = false;
  const { lk, fake } = await joined(host, (k, say) => {
    if (k.path === "/remove") {
      removes.push(k.body);
      if (letEnd) return say(200, { state: "ended" });
      const [status, data] = answers[tries++ % answers.length]();
      return say(status, data);
    }
    return say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }, { delay: 200 });
  });
  try {
    await until(() => person(sam, lk), (p) => p?.state === "active", "active");
    // something sealed first, so the link's counter has moved
    await sam.api.post(`/os/api/messages/people/${lk}/text`, { text: "Bye for now." });
    await until(() => linksFile(sam).links.find((l: any) => l.id === lk)?.n, (n) => n >= 1, "a message sealed");
    assert.equal((await sam.api.del(`/os/api/messages/people/${lk}?forget=1`)).status, 200);
    const kept = () => linksFile(sam).links.find((l: any) => l.id === lk);
    await until(() => tries, (n) => n >= 4, "signed answers that aren't \"ended\" (an error, busy, a refusal)");
    assert.ok(kept()?.tell, "a signed error, busy or refusal leaves the removal still to tell");
    assert.ok(kept()?.forgotten, "(and the owner forgot the history meanwhile)");
    letEnd = true;
    await until(() => kept(), (l) => l === undefined, "the removal to be done once the host says it ended");
    // every removal carried the signed counter, past anything sealed before it
    assert.ok(removes.length >= 4);
    for (const b of removes) assert.ok(Number.isSafeInteger(b?.n) && b.n >= 2, `the removal's counter: ${JSON.stringify(b)}`);
  } finally { fake.close(); }
});

test("round 2 A4: a host takes a removal only past the last control it applied, and box keys go by that counter, not their time", async () => {
  const kit = standIn("Vi");
  const { link, pin, hostBox } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link };
  const robinFp = mc.fp(pin);
  // a sealed control at counter 5 (receipts off)
  const ctl = sealFrom(kit, { link, toFp: robinFp, toBox: hostBox, n: 5, fields: { kind: "control", what: "receipts", on: false } });
  assert.equal((await call(robin.box.base, "/send", as, { envs: [ctl] })).status, 200);
  // box keys: one made a day before the first (an earlier time, a later counter) is taken; one made now with an
  // earlier counter is not
  const older = mc.boxPair(), newer = mc.boxPair();
  const olderKey = mc.signBox(kit.sign, { id: mc.newId(12), pub: older.pub, createdAt: kit.boxKey.createdAt - 86_400_000 });
  const newerKey = mc.signBox(kit.sign, { id: mc.newId(12), pub: newer.pub, createdAt: Date.now() });
  const sealedTo = async (text: string) => {
    const id = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text })).data.item.id;
    return outFile(robin, link).items.find((o: any) => o.msg === id)?.env?.box;
  };
  assert.equal((await call(robin.box.base, "/inbox", as, { after: 0, wait: 0, box: olderKey, n: 6 })).status, 200);
  assert.equal(await sealedTo("One."), olderKey.id, "a later counter wins, whatever the key's own time says");
  assert.equal((await call(robin.box.base, "/inbox", as, { after: 0, wait: 0, box: newerKey, n: 5 })).status, 200);
  assert.equal(await sealedTo("Two."), olderKey.id, "an earlier counter changes nothing, whatever the key's own time says");
  // a removal at or below the last control applied (the receipts one, 5: a box key moves only its own counter, so a
  // control sealed before it and carried after it still counts): refused, signed, saying where it stands; the link stays
  const stale = await call(robin.box.base, "/remove", as, { n: 5 });
  assert.equal(stale.status, 409, JSON.stringify(stale.data));
  assert.equal(stale.data.state, "stale");
  assert.equal(stale.data.ctl, 5);
  assert.ok(stale.signedBy(pin));
  assert.equal((await person(robin, link)).state, "active");
  assert.equal((await call(robin.box.base, "/remove", as, {})).status, 400, "a removal says its counter");
  const gone = await call(robin.box.base, "/remove", as, { n: 6 });
  assert.equal(gone.status, 200, JSON.stringify(gone.data));
  assert.equal(gone.data.state, "ended");
  assert.equal((await person(robin, link)).state, "ended");
});
