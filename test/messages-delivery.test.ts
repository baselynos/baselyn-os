// Messages' delivery (server/messages.ts, docs/MESSAGES.md "Delivery"): the sender knows what really happened to each
// message. A message the other OS couldn't open is reported back and shows "Couldn't be delivered" with a plain reason;
// it can be sent again. What a door says about a batch counts only for that batch; a caller that comes back behind what
// was already taken is told there's a gap; a removal reaches the other OS even when it's away; a read through archived
// pages says so for every message in them. Two throwaway OSes and stand-ins. All names are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import * as mc from "../server/messages-crypto.ts";
import { start, stop } from "./helpers.ts";
import {
  call, encode, fakeHost, item, linkedTo, notes, outFile, person, sealFrom, side, sleep, standIn, thread, until, type Side, yesTo, yesJoin
} from "./messages-kit.ts";

let robin: Side, sam: Side, link = "";
const Q = mc.newId(12); // a stand-in host's queue
before(async () => {
  [robin, sam] = await Promise.all([side("Robin"), side("Sam", { BWOS_MESSAGES_LIVE_MAX: "10" })]);
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  const joined = await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) });
  assert.equal(joined.status, 200, JSON.stringify(joined.data));
  link = joined.data.person.id;
  await robin.api.post(`/os/api/messages/people/${link}/accept`);
  await until(() => person(sam, link), (p) => p?.state === "active", "linked");
});
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

test("B1: a message the other OS couldn't open is reported back: Couldn't be delivered, with a reason, and it can go again", async () => {
  const kit = standIn("Kit");
  const { link: kl } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link: kl };
  const msg = (await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: "Did this reach you?" })).data.item.id as string;
  const got = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 });
  const seq = got.data.items.find((i: any) => i.env.id === msg).seq as number;
  // Kit's OS says it couldn't open that one (sealed to a key it no longer has); everything else up to it arrived
  const ack = await call(robin.box.base, "/ack", as, { q: got.data.q, upTo: got.data.items.at(-1).seq, refused: [{ seq, why: "box" }] });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  const failed = await item(robin, kl, msg);
  assert.equal(failed.out.state, "failed");
  assert.match(failed.out.why, /Couldn't be delivered/);
  assert.match(failed.out.why, /key/);
  assert.ok(!(outFile(robin, kl)?.items ?? []).some((o: any) => o.msg === msg), "it left the queue, and the item says why");
  // Send again: the same message, sealed anew, on its way
  const again = await robin.api.post(`/os/api/messages/people/${kl}/items/${msg}/again`);
  assert.equal(again.status, 200, JSON.stringify(again.data));
  assert.equal(again.data.item.out.state, "queued");
  const next = await call(robin.box.base, "/inbox", as, { q: got.data.q, after: got.data.items.at(-1).seq, wait: 0 });
  const env = next.data.items.find((i: any) => i.env.id === msg)?.env;
  assert.ok(env, "the same message goes again");
  const body = JSON.parse(mc.open(mc.envelopeOf(env)!, (id) => (id === kit.boxKey.id ? kit.box : null), next.data.card.sign).body.toString("utf8"));
  assert.equal(body.text, "Did this reach you?");
  await call(robin.box.base, "/ack", as, { q: got.data.q, upTo: next.data.items.at(-1).seq });
  assert.equal((await item(robin, kl, msg)).out.state, "sent");
  // what a door says about a message never refused stays plain: a refusal of something not handed over counts for nothing
  const late = (await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: "Not handed over yet." })).data.item.id;
  await call(robin.box.base, "/ack", as, { q: got.data.q, upTo: next.data.items.at(-1).seq, refused: [{ seq: 10_000, why: "box" }] });
  assert.equal((await item(robin, kl, late)).out.state, "queued");
  // a locked note can't be sent again (its value isn't kept here): said plainly
  await robin.api.post(`/os/api/messages/people/${kl}/check`, { match: true });
  const lockedMsg = (await robin.api.post(`/os/api/messages/people/${kl}/locked`, { label: "Gate", secret: "1234" })).data.item.id;
  const g2 = await call(robin.box.base, "/inbox", as, { q: got.data.q, after: next.data.items.at(-1).seq, wait: 0 });
  const lseq = g2.data.items.find((i: any) => i.env.id === lockedMsg).seq;
  await call(robin.box.base, "/ack", as, { q: got.data.q, upTo: g2.data.items.at(-1).seq, refused: [{ seq: lseq, why: "open" }] });
  assert.equal((await item(robin, kl, lockedMsg)).out.state, "failed");
  const no = await robin.api.post(`/os/api/messages/people/${kl}/items/${lockedMsg}/again`);
  assert.equal(no.status, 409);
  assert.match(no.data.error, /new one/i);
});

test("B1, B2: a caller reports what it couldn't open, again until the host's signed answer takes it; it re-sends its box key every time", async () => {
  const host = standIn("Max"), lk = mc.newId();
  let n = 0, stage: "first" | "lost" | "confirmed" = "first";
  const fake = await fakeHost(host, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/ack") return stage === "first" ? (stage = "lost", say(200, { state: "active", q: Q, floor: 0 }, { unsigned: true })) : say(200, { state: "active", q: Q, floor: 0 });
    if (k.path === "/inbox") {
      // the first answer: one message sealed to a box key Sam's OS never had
      if (n++ === 0) return say(200, { state: "active", q: Q, items: [{ seq: 1, env: sealFrom(host, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: { id: mc.newId(12), pub: mc.boxPair().pub }, n: 1, fields: { kind: "text", text: "lost" } }) }], floor: 0 });
      // (the host takes the refusal with the place it came with: its answer says place 1 is where Sam is)
      if (stage === "lost" && k.body?.refused?.length) stage = "confirmed";
      return say(200, { state: "active", q: Q, items: [], floor: stage === "confirmed" ? 1 : 0 }, { delay: 400 });
    }
    say(404, { state: "none" });
  });
  try {
    const j = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: host.card })));
    assert.equal(j.status, 200, JSON.stringify(j.data));
    await until(() => stage, (s) => s === "confirmed", "the refusal to come again on the next inbox call (its acknowledgment's answer was lost)");
    const inboxes = fake.state.calls.filter((c) => c.path === "/inbox");
    const withRefusal = inboxes.find((c) => c.body?.refused?.length);
    assert.deepEqual(withRefusal!.body.refused, [{ seq: 1, why: "box" }]);
    assert.ok(inboxes.every((c) => mc.boxKeyOf(c.body?.box, fake.state.samSign)), "every inbox call carries Sam's box key, signed (B2), waiting or not");
    // once a signed answer took it, it's not said again
    const count = fake.state.calls.length;
    await until(() => fake.state.calls.length, (c) => c >= count + 2, "more calls");
    assert.ok(fake.state.calls.slice(count).filter((c) => c.path === "/inbox").every((c) => !c.body?.refused?.length), "confirmed: not reported again");
    assert.equal((await sam.api.del(`/os/api/messages/people/${lk}?forget=1`)).status, 200);
  } finally { fake.close(); }
});

test("B2: the host takes the caller's newer box key from its inbox calls, even while it waits for the yes", async () => {
  const kit = standIn("Bo");
  const { link: kl, pin } = await linkedTo(robin, kit, { accept: false });
  const fresh = mc.boxPair(), newer = mc.signBox(kit.sign, { id: mc.newId(12), pub: fresh.pub, createdAt: Date.now() + 1000 });
  const asked = await call(robin.box.base, "/inbox", { sign: kit.sign, link: kl }, { after: 0, wait: 0, state: "waiting", box: newer, n: 1 });
  assert.equal(asked.data.state, "waiting");
  await robin.api.post(`/os/api/messages/people/${kl}/accept`);
  const msg = (await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: "Sealed to your newer key." })).data.item.id;
  const got = await call(robin.box.base, "/inbox", { sign: kit.sign, link: kl }, { after: 0, wait: 0 });
  const env = mc.envelopeOf(got.data.items.find((i: any) => i.env.id === msg).env)!;
  assert.equal(env.box, newer.id, "sealed to the box key the caller sent while it waited");
  assert.equal(JSON.parse(mc.open(env, (id) => (id === newer.id ? fresh : null), pin).body.toString()).text, "Sealed to your newer key.");
});

test("B3: what a door says about a batch counts only for that batch", async () => {
  const host = standIn("Nia"), lk = mc.newId();
  let honest = false, sends = 0;
  const fake = await fakeHost(host, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") return say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }, { delay: 300 });
    if (k.path === "/send") {
      sends++;
      const ids: string[] = k.body.envs.map((e: any) => e.id);
      if (!honest) return say(200, { state: "active", results: [{ id: mc.newId(), ok: true }] });
      return say(200, { state: "active", results: ids.map((id) => ({ id, ok: true })) });
    }
    say(200, { state: "active" });
  });
  try {
    const j = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: host.card })));
    await until(() => person(sam, j.data.person.id), (p) => p?.state === "active", "active");
    const msg = (await sam.api.post(`/os/api/messages/people/${lk}/text`, { text: "Batch of one." })).data.item.id;
    await until(() => sends, (s) => s >= 1, "Sam's OS to send");
    await sleep(2000);
    assert.equal((await item(sam, lk, msg)).out.state, "queued", "results for other ids are no progress");
    assert.ok(sends <= 4, `and no progress means backing off, not sending again at once (${sends} sends in 2 s)`);
    honest = true;
    await until(() => item(sam, lk, msg), (i) => i?.out?.state === "sent", "an answer for exactly the batch sent", 30_000);
    assert.equal((await sam.api.del(`/os/api/messages/people/${lk}?forget=1`)).status, 200);
  } finally { fake.close(); }
});

test("round 2 A8: a refusal is said again until the host's answer shows it took it, however many signed answers come first", async () => {
  const host = standIn("Ola"), lk = mc.newId();
  let n = 0, confirm = false;
  const fake = await fakeHost(host, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/ack") return say(200, { state: "active", q: Q, floor: confirm ? 1 : 0 });
    if (k.path === "/inbox") {
      if (n++ === 0) return say(200, { state: "active", q: Q, items: [{ seq: 1, env: sealFrom(host, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: { id: mc.newId(12), pub: mc.boxPair().pub }, n: 1, fields: { kind: "text", text: "never opens" } }) }], floor: 0 });
      // signed answers that don't show place 1 taken (a host that came back from an older copy, say)
      return say(200, { state: "active", q: Q, items: [], floor: confirm ? 1 : 0 }, { delay: 200 });
    }
    say(404, { state: "none" });
  });
  try {
    const j = await sam.api.post("/os/api/messages/join", yesJoin(encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: host.card })));
    assert.equal(j.status, 200, JSON.stringify(j.data));
    const told = () => fake.state.calls.filter((c) => c.path === "/inbox" && c.body?.refused?.some((r: any) => r.seq === 1)).length;
    await until(told, (x) => x >= 4, "the refusal said on four inbox calls, each answered signed without taking it");
    confirm = true;
    await until(() => fake.state.calls.length, (c) => c > 0, "");
    const at = fake.state.calls.length;
    await until(() => fake.state.calls.length, (c) => c >= at + 4, "more calls once it's taken");
    const later = fake.state.calls.slice(at + 2).filter((c) => c.path === "/inbox");
    assert.ok(later.length && later.every((c) => !c.body?.refused?.length), "once the answer shows it taken, it isn't said again");
    assert.equal((await sam.api.del(`/os/api/messages/people/${lk}?forget=1`)).status, 200);
  } finally { fake.close(); }
});

test("B4: a caller back from an old copy of its data is told there's a gap, not quietly skipped past it", async () => {
  const keep = join(sam.box.dir, "messages-copy");
  await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Before the copy." });
  await until(() => thread(sam, link), (t) => t.items.some((i: any) => i.text === "Before the copy."), "Sam to have it");
  await until(() => outFile(robin, link), (o) => !(o?.items ?? []).length, "Robin's queue to empty");
  await stop(sam.srv);
  cpSync(join(sam.data, "messages"), keep, { recursive: true });
  sam.srv = await start(sam.box, sam.env);
  for (const t of ["One.", "Two.", "Three."]) await robin.api.post(`/os/api/messages/people/${link}/text`, { text: t });
  await until(() => thread(sam, link), (t) => t.items.some((i: any) => i.text === "Three."), "Sam to get all three");
  await until(() => outFile(robin, link), (o) => !(o?.items ?? []).length, "and Robin's queue to empty again");
  // Sam's OS is put back as it was before those three
  await stop(sam.srv);
  rmSync(join(sam.data, "messages"), { recursive: true, force: true });
  cpSync(keep, join(sam.data, "messages"), { recursive: true });
  sam.srv = await start(sam.box, sam.env);
  const t = await until(() => thread(sam, link), (x) => (x.gaps ?? []).length > 0, "Sam's thread to say there's a gap");
  assert.ok(!t.items.some((i: any) => i.text === "Two."), "(the three are gone from this copy)");
  const g = t.gaps.at(-1);
  assert.equal(g.who, "mine", "it's Sam's own OS that went back");
  assert.equal(g.after, t.items.at(-1).seq, "the line sits right after the last message this copy has (by its place, not a time)");
  assert.ok(g.at > 0 && g.at <= Date.now(), "and says when it was noticed");
  // Robin's side says the same of Sam's OS, once
  const r = await until(() => thread(robin, link), (x) => (x.gaps ?? []).some((y: any) => y.who === "theirs"), "Robin's thread to say Sam's OS went back");
  assert.equal(r.gaps.filter((y: any) => y.who === "theirs").length, 1);
  // and it carries on from where the host is: a new message arrives
  await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "After the gap." });
  await until(() => thread(sam, link), (x) => x.items.some((i: any) => i.text === "After the gap."), "the next one to arrive");
  await sleep(500);
  assert.equal((await thread(robin, link)).gaps.filter((y: any) => y.who === "theirs").length, 1, "said once, not on every call");
});

// ── review round 2: a host that comes back from an older copy loses and skips nothing ──
/** Robin's OS stopped, its Messages folder put back as `keep` had it, and started again. */
async function restoreRobin(keep: string) {
  await stop(robin.srv);
  rmSync(join(robin.data, "messages"), { recursive: true, force: true });
  cpSync(keep, join(robin.data, "messages"), { recursive: true });
  robin.srv = await start(robin.box, robin.env);
}
async function copyRobin(name: string) {
  const keep = join(robin.box.dir, name);
  await until(() => outFile(robin, link), (o) => !(o?.items ?? []).length, "Robin's queue to empty");
  await stop(robin.srv);
  cpSync(join(robin.data, "messages"), keep, { recursive: true });
  robin.srv = await start(robin.box, robin.env);
  return keep;
}
const texts = async (who: Side) => ((await thread(who, link)).items as any[]).map((i) => i.text);

test("round 2 B: a host put back from an older copy: three new texts all arrive, both sides show the gap, nothing is marked sent unseen", async () => {
  await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Before Robin's copy." });
  await until(() => texts(sam), (t) => t.includes("Before Robin's copy."), "Sam to have it");
  const keep = await copyRobin("robin-copy-1");
  for (const x of ["After one.", "After two."]) await robin.api.post(`/os/api/messages/people/${link}/text`, { text: x });
  await until(() => texts(sam), (t) => t.includes("After two."), "Sam to have both");
  await until(() => outFile(robin, link), (o) => !(o?.items ?? []).length, "and Robin's queue to empty");
  // Robin's OS goes back to the copy, then three new texts
  await restoreRobin(keep);
  const ids: string[] = [];
  for (const x of ["New one.", "New two.", "New three."]) ids.push((await robin.api.post(`/os/api/messages/people/${link}/text`, { text: x })).data.item.id);
  const got = await until(() => texts(sam), (t) => ["New one.", "New two.", "New three."].every((x) => t.includes(x)), "Sam to get all three new texts");
  assert.ok(got.includes("After two."), "(and Sam still has what came before the copy was put back)");
  for (const id of ids) await until(() => item(robin, link, id), (i) => i?.out?.state === "delivered" || i?.out?.state === "sent", `Robin's ${id} sent only once taken`);
  // both sides say it, with when, each where its own thread was then
  const r = await thread(robin, link), s = await thread(sam, link);
  const rg = r.gaps.find((g: any) => g.who === "mine"), sg = s.gaps.find((g: any) => g.who === "theirs");
  assert.ok(rg, `Robin's thread says its OS went back: ${JSON.stringify(r.gaps)}`);
  assert.ok(sg, `Sam's thread says Robin's OS went back: ${JSON.stringify(s.gaps)}`);
  assert.ok(r.items.some((i: any) => i.seq === rg.after && i.text === "Before Robin's copy."), "Robin's line sits after the last message its copy has");
  assert.ok(rg.at > 0 && sg.at > 0);
});

test("round 2 B: a caller ahead of a host put back from an older copy still gets the one text the host has now", async () => {
  const keep = await copyRobin("robin-copy-2");
  for (const x of ["Ahead one.", "Ahead two.", "Ahead three."]) await robin.api.post(`/os/api/messages/people/${link}/text`, { text: x });
  await until(() => texts(sam), (t) => t.includes("Ahead three."), "Sam to have all three");
  await until(() => outFile(robin, link), (o) => !(o?.items ?? []).length, "and Robin's queue to empty");
  await restoreRobin(keep);
  // one text: its place in Robin's queue is behind where Sam already is
  const id = (await robin.api.post(`/os/api/messages/people/${link}/text`, { text: "Just one now." })).data.item.id;
  await until(() => texts(sam), (t) => t.includes("Just one now."), "Sam to get it");
  await until(() => item(robin, link, id), (i) => i?.out?.state === "delivered", "and Robin to hear it was delivered");
});

test("round 2 B: a place the caller claims past what was handed over skips nothing below it", async () => {
  const kit = standIn("Hal");
  const { link: kl } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link: kl };
  const ids: string[] = [];
  for (const x of ["First.", "Second.", "Third."]) ids.push((await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: x })).data.item.id);
  // the caller says it has place 1 though nothing was handed over: the host serves from its own place, the first one
  const got = await call(robin.box.base, "/inbox", as, { after: 1, wait: 0 });
  assert.equal(got.status, 200, JSON.stringify(got.data));
  assert.deepEqual(got.data.items.map((i: any) => i.env.id), ids, "everything not taken yet, from the start of the queue");
  assert.equal((await item(robin, kl, ids[0])).out.state, "queued", "and the first isn't marked sent by a place nobody was handed");
  // in that queue, a place counts for what was handed over: all three
  const ack = await call(robin.box.base, "/ack", as, { q: got.data.q, upTo: got.data.items.at(-1).seq });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  for (const id of ids) assert.equal((await item(robin, kl, id)).out.state, "sent");
  // a place in another queue (or none) takes nothing
  const more = (await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: "Fourth." })).data.item.id;
  const next = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 });
  await call(robin.box.base, "/ack", as, { q: mc.newId(12), upTo: next.data.items.at(-1).seq });
  assert.equal((await item(robin, kl, more)).out.state, "queued");
});

test("B6: marking read through archived pages sends read for every message in them", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 14; i++) ids.push((await robin.api.post(`/os/api/messages/people/${link}/text`, { text: `Line ${i}.` })).data.item.id);
  const t = await until(() => thread(sam, link), (x) => x.items.some((i: any) => i.id === ids.at(-1)), "Sam to get all fourteen");
  assert.ok((await import("node:fs")).readdirSync(join(sam.data, "messages")).some((f) => f.includes(".older-")), "(Sam's thread rolled into an archived page)");
  await sam.api.post(`/os/api/messages/people/${link}/read`, { upTo: t.items.at(-1).seq });
  for (const id of ids) await until(() => item(robin, link, id), (i) => !!i?.out?.readAt, `read to come back for ${id}`);
});

test("B5: a removal reaches the other OS even when it's away, both ways", async () => {
  // Sam's side removes Robin while Robin's OS is down: it stops on Sam's side at once, and Robin's OS hears once it's back
  await stop(robin.srv);
  const r = await sam.api.del(`/os/api/messages/people/${link}`);
  assert.equal(r.status, 200);
  assert.equal((await person(sam, link)).state, "removed");
  robin.srv = await start(robin.box, robin.env);
  await until(() => person(robin, link), (p) => p?.state === "ended", "Robin's OS to hear it once it's back", 30_000);
  await until(() => notes(robin), (n) => n.some((x) => x.title === "Sam removed you"), "Robin's notice");
  assert.ok((await thread(robin, link)).items.length > 3, "each side keeps its own history");
  assert.ok((await thread(sam, link)).items.length > 3);

  // the other way: Robin's side removes a link while Sam's OS is down; Sam's OS hears on its next knock
  const inv = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  const j = await sam.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) });
  const l2 = j.data.person.id;
  await robin.api.post(`/os/api/messages/people/${l2}/accept`);
  await until(() => person(sam, l2), (p) => p?.state === "active", "linked again");
  await stop(sam.srv);
  assert.equal((await robin.api.del(`/os/api/messages/people/${l2}`)).status, 200);
  sam.srv = await start(sam.box, sam.env);
  await until(() => person(sam, l2), (p) => p?.state === "ended", "Sam's OS to hear on its next knock");

  // forgetting while the removal still has to be told: it's told all the same
  const inv3 = await robin.api.post("/os/api/messages/invites", { url: robin.box.base });
  const l3 = (await sam.api.post("/os/api/messages/join", { code: inv3.data.code, local: yesTo(inv3.data.code) })).data.person.id;
  await robin.api.post(`/os/api/messages/people/${l3}/accept`);
  await until(() => person(sam, l3), (p) => p?.state === "active", "linked a third time");
  await stop(robin.srv);
  assert.equal((await sam.api.del(`/os/api/messages/people/${l3}?forget=1`)).status, 200);
  assert.equal(await person(sam, l3), undefined, "gone from Sam's list at once");
  robin.srv = await start(robin.box, robin.env);
  await until(() => person(robin, l3), (p) => p?.state === "ended", "and Robin's OS still hears it", 30_000);
  await sleep(100);
});

test("fix pass 3 A2: a key changed while a link waits for its yes is taken once it's linked, and a locked note goes", async () => {
  const [kai, lee] = await Promise.all([side("Kai"), side("Lee")]);
  try {
    const inv = await lee.api.post("/os/api/messages/invites", { url: lee.box.base });
    const joined = await kai.api.post("/os/api/messages/join", { code: inv.data.code, local: yesTo(inv.data.code) });
    assert.equal(joined.status, 200, JSON.stringify(joined.data));
    const kl = joined.data.person.id as string;
    await until(() => person(lee, kl), (p) => p?.state === "asked", "Lee to be asked");
    assert.equal((await person(kai, kl)).state, "waiting");
    // eight days on, nobody has said yes yet: both OSes start again on a clock moved on, and each makes a new box key
    // (rounded to whole seconds, as the OS's own test clock takes it)
    const shift = String(8 * 86_400_000);
    const keys = (s: Side) => JSON.parse(readFileSync(join(s.data, "messages", "identity.json"), "utf8")).boxes as { id: string }[];
    const was = { kai: keys(kai)[0].id, lee: keys(lee)[0].id };
    await Promise.all([stop(kai.srv), stop(lee.srv)]);
    for (const s of [kai, lee]) s.srv = await start(s.box, { ...s.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: shift });
    for (const s of [kai, lee]) await until(() => keys(s), (b) => b.length === 2, `${s.name}'s new box key`, 90_000);
    assert.notEqual(keys(kai)[1].id, was.kai);
    // a late yes, then a locked note each way: each is sealed to the other's new key, so it goes at once
    assert.equal((await lee.api.post(`/os/api/messages/people/${kl}/accept`)).status, 200);
    await until(() => person(kai, kl), (p) => p?.state === "active", "Kai to hear the yes", 30_000);
    const from = async (a: Side, b: Side, label: string) => {
      const r = await a.api.post(`/os/api/messages/people/${kl}/locked`, { label, secret: "made-up-code-4471", opens: 1, anyway: true });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      const msg = r.data.item.id as string;
      await until(() => item(b, kl, msg), (i) => i?.kind === "locked" && i?.dir === "in", `${b.name} to get "${label}"`, 30_000);
    };
    await from(lee, kai, "Lee's first note");
    await from(kai, lee, "Kai's first note");
  } finally {
    await Promise.all([kai?.srv && stop(kai.srv), lee?.srv && stop(lee.srv)]);
  }
});
