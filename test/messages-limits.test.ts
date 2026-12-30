// Messages' limits on what crosses (docs/MESSAGES.md; the fix list's section G3): a body or an answer is taken only as
// an OS writes one, plainly, with no room to pad an envelope past its size; what comes in is measured against the
// folder's cap before anything is kept, by the host and by the caller; and one receipt rewrites only a few pages of older
// messages. Throwaway OSes and stand-ins; every value is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as mc from "../server/messages-crypto.ts";
import { start, stop } from "./helpers.ts";
import { call, encode, fakeHost, linkedTo, linksFile, person, sealFrom, side, sleep, standIn, thread, until, yesTo, type Side } from "./messages-kit.ts";

const Q = mc.newId(12);
let robin: Side;
before(async () => { robin = await side("Robin", { BWOS_MESSAGES_LIVE_MAX: "10" }); });
after(async () => { if (robin?.srv) await stop(robin.srv); });

/** Bytes the Messages folder holds now, every file in it. */
const used = (s: Side) => readdirSync(join(s.data, "messages")).reduce((n, f) => n + statSync(join(s.data, "messages", f)).size, 0);

test("round 2 G3: a door body padded past how an OS writes it is refused, by a byte", async () => {
  const mo = standIn("Mo");
  const { link: l, pin, hostBox } = await linkedTo(robin, mo);
  const env = sealFrom(mo, { link: l, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "text", text: "Padded" } });
  const plain = JSON.stringify({ box: mo.boxKey, envs: [env] });
  for (const raw of [plain.replace('"v":1', '"v": 1'), plain.replace(env.id.slice(0, 1), `\\u00${env.id.charCodeAt(0).toString(16)}`)]) {
    const r = await call(robin.box.base, "/send", { sign: mo.sign, link: l }, null, { raw });
    assert.equal(r.status, 400, `${raw.length - plain.length} byte(s) over: ${JSON.stringify(r.data)}`);
  }
  assert.equal((await thread(robin, l)).items.length, 0, "nothing came in");
  assert.equal((await call(robin.box.base, "/send", { sign: mo.sign, link: l }, null, { raw: plain })).status, 200, "written plainly, it's taken");
});

test("round 2 G3: an answer padded past how an OS writes it is never used, signed or not", async () => {
  const sam = await side("Sam");
  const nia = standIn("Nia"), lk = mc.newId();
  let pad = true;
  const fake = await fakeHost(nia, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") {
      const env = sealFrom(nia, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: fake.state.samBox!, n: 1, fields: { kind: "text", text: "Hello from Nia" } });
      if (k.body.after < 1) return say(200, { state: "active", q: Q, items: [{ seq: 1, env }], floor: 0, top: 1 }, pad ? { bytes: (b) => Buffer.from(b.toString("utf8").replace('"seq":1', '"seq": 1')) } : {});
      return say(200, { state: "active", q: Q, items: [], floor: 1, top: 1 }, { delay: 300 });
    }
    say(200, { state: "active" });
  });
  try {
    const code = encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: nia.card });
    assert.equal((await sam.api.post("/os/api/messages/join", { code, local: yesTo(code) })).status, 200);
    await sleep(1500);
    assert.equal((await thread(sam, lk)).items.length, 0, "a padded answer brings nothing in");
    pad = false;
    await until(() => thread(sam, lk), (t) => t.items.length === 1, "written plainly, it comes in");
  } finally { fake.close(); await stop(sam.srv); }
});

test("round 2 G3: the host measures a send against the folder's cap before keeping any of it", async () => {
  const vee = await side("Vee");
  try {
    const kit = standIn("Kit");
    const { link: l, pin, hostBox } = await linkedTo(vee, kit);
    // room for about two long messages more, no more
    await stop(vee.srv);
    vee.srv = await start(vee.box, { ...vee.env, BWOS_MESSAGES_QUOTA: String(used(vee) + 16_000) });
    let n = 0;
    const long = () => sealFrom(kit, { link: l, toFp: mc.fp(pin), toBox: hostBox, n: ++n, fields: { kind: "text", text: "y".repeat(5000) + n } });
    const big = await call(vee.box.base, "/send", { sign: kit.sign, link: l }, { box: kit.boxKey, envs: Array.from({ length: 6 }, long) });
    assert.equal(big.status, 507, JSON.stringify(big.data));
    assert.equal((await thread(vee, l)).items.length, 0, "none of it was kept");
    const one = await call(vee.box.base, "/send", { sign: kit.sign, link: l }, { box: kit.boxKey, envs: [long()] });
    assert.equal(one.status, 200, `what fits still comes in: ${JSON.stringify(one.data)}`);
    assert.equal((await thread(vee, l)).items.length, 1);
  } finally { await stop(vee.srv); }
});

test("round 2 G3: the caller takes only what fits under the folder's cap, and asks for the rest again later", async () => {
  const wyn = await side("Wyn");
  const ivy = standIn("Ivy"), lk = mc.newId();
  let ready = false; // (nothing waits for Wyn until its cap is set)
  const fake = await fakeHost(ivy, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") {
      if (!ready) return say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }, { delay: 300 });
      const after = Number(k.body.after) || 0;
      const items = [1, 2, 3, 4, 5].filter((n) => n > after).map((n) => ({ seq: n, env: sealFrom(ivy, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: fake.state.samBox!, n, fields: { kind: "text", text: "z".repeat(5000) + n } }) }));
      return items.length ? say(200, { state: "active", q: Q, items, floor: after, top: 5 }) : say(200, { state: "active", q: Q, items: [], floor: 5, top: 5 }, { delay: 300 });
    }
    say(200, { state: "active" });
  });
  try {
    const code = encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: ivy.card });
    assert.equal((await wyn.api.post("/os/api/messages/join", { code, local: yesTo(code) })).status, 200);
    await until(() => person(wyn, lk), (p) => p?.state === "active", "active");
    await stop(wyn.srv);
    const cap = used(wyn) + 16_000;
    wyn.srv = await start(wyn.box, { ...wyn.env, BWOS_MESSAGES_QUOTA: String(cap) });
    ready = true;
    await until(() => thread(wyn, lk), (t) => t.items.length >= 1, "what fits to come in");
    await sleep(1500);
    const got = (await thread(wyn, lk)).items.length;
    assert.ok(got >= 1 && got < 5, `only what fits came in (${got} of 5)`);
    assert.ok(used(wyn) <= cap, `the folder stays within its cap (${used(wyn)} of ${cap})`);
    assert.equal(linksFile(wyn).links.find((l: any) => l.id === lk).cursor, got, "and nothing is skipped: the rest is asked for again");
  } finally { fake.close(); await stop(wyn.srv); }
});

test("round 2 G3: one receipt rewrites only a few pages of older messages", async () => {
  const kai = standIn("Kai");
  const { link: kl, pin, hostBox } = await linkedTo(robin, kai);
  for (let n = 1; n <= 60; n++) assert.equal((await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: `Note ${n}` })).status, 200);
  const dir = join(robin.data, "messages");
  const pages = readdirSync(dir).filter((f) => f.startsWith(`thread-${kl}.older-`)).sort((a, b) => Number(/older-(\d+)/.exec(a)![1]) - Number(/older-(\d+)/.exec(b)![1]));
  assert.ok(pages.length >= 8, `the thread has many pages of older messages (${pages.length})`);
  const firstOf = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")).items.find((i: any) => i.dir === "out").id as string;
  const before = Object.fromEntries(pages.map((f) => [f, readFileSync(join(dir, f), "utf8")]));
  const env = sealFrom(kai, { link: kl, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "receipt", what: "read", ids: pages.map(firstOf) } });
  const sent = await call(robin.box.base, "/send", { sign: kai.sign, link: kl }, { box: kai.boxKey, envs: [env] });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const changed = pages.filter((f) => readFileSync(join(dir, f), "utf8") !== before[f]);
  assert.ok(changed.length >= 1 && changed.length <= 4, `a few pages were rewritten, not ${changed.length} of ${pages.length}`);
});
