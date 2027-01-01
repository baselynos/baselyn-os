// Messages' guards from the security review (docs/MESSAGES.md; the fix list's section G): a failure nobody signed
// destroys nothing; the caller keeps the host's limits (its hour's allowance and the folder's size) and backs off when the
// host answers with nothing new; a receipt for archived messages reads only the page it names; no link is fetched because
// a thread was opened; the backup script leaves unopened locked notes out; a box key must be fresh; the door's bodies have
// a time limit and a limit at once, and the link's state is checked before a big one is read; switching off stops a join
// and a body on its way; an invite into the owner's own network needs a yes; an older control message changes nothing;
// and Messages needs a sign-in. Throwaway OSes and stand-ins; all names and values are made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import * as mc from "../server/messages-crypto.ts";
import { fencedLookup } from "../server/remote-fence.ts";
import { start, stop, TOKEN } from "./helpers.ts";
import {
  call, decode, DOOR, encode, fakeHost, holding, item, linkedTo, linksFile, outFile, person, sealFrom, side, sleep, standIn, thread, until, type Side, yesTo
} from "./messages-kit.ts";

const DAY = 86_400_000, HOUR = 3_600_000;
const Q = mc.newId(12); // a stand-in host's queue
let robin: Side, sam: Side;
before(async () => {
  [robin, sam] = await Promise.all([
    // Robin: a door with a short time for a body and two at once from one address; link previews on (a thread opened
    // must still fetch nothing); small thread files, so archived pages come quickly
    side("Robin", { BWOS_PREVIEWS: "on", BWOS_MESSAGES_BODY_MS: "800", BWOS_MESSAGES_READING_PER_ADDRESS: "2", BWOS_MESSAGES_LIVE_MAX: "10" }),
    // Sam: three messages an hour per link, to see the caller keep the host's allowance
    side("Sam", { BWOS_MESSAGES_IN_HOURLY: "3" }),
  ]);
});
after(async () => { await Promise.all([robin?.srv && stop(robin.srv), sam?.srv && stop(sam.srv)]); });

/** A fake OS's invite, joined by Sam (local: an address on this machine). */
async function joinFake(s: Side, fake: { url: string }, host: ReturnType<typeof standIn>, o: { local?: boolean } = { local: true }) {
  const code = encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: host.card });
  return s.api.post("/os/api/messages/join", { code, ...(o.local && { local: yesTo(code) }) });
}
/** A text (or anything) the fake host seals for Sam, once it knows Sam's box key. */
const sealedFor = (fake: Awaited<ReturnType<typeof fakeHost>>, host: ReturnType<typeof standIn>, lk: string, n: number, fields: Record<string, unknown>) =>
  sealFrom(host, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: fake.state.samBox!, n, fields });

/** A request whose body comes slowly (or never): written raw, so the test decides every byte. Resolves when the OS
 *  answers or closes the connection, with how long that took and the status line. */
function slow(base: string, path: string, headers: Record<string, string>, length: number, sendNow = "", method = "POST") {
  const u = new URL(base), sock = connect(Number(u.port), u.hostname), t0 = Date.now();
  const head = [`${method} ${path} HTTP/1.1`, `host: ${u.host}`, "content-type: application/json", `content-length: ${length}`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), "", ""].join("\r\n");
  sock.write(head + sendNow);
  const done = new Promise<{ ms: number; status: number | null }>((resolveIt) => {
    let got = "";
    const finish = () => resolveIt({ ms: Date.now() - t0, status: /^HTTP\/1\.1 (\d{3})/.exec(got)?.[1] ? Number(/^HTTP\/1\.1 (\d{3})/.exec(got)![1]) : null });
    sock.on("data", (c) => { got += c.toString("latin1"); if (/\r\n\r\n/.test(got)) { finish(); sock.destroy(); } });
    sock.on("close", finish);
    sock.on("error", () => {});
    // (never held open longer than this, whatever the OS does: a test that fails, fails in time)
    setTimeout(() => sock.destroy(), 6000).unref();
  });
  return { sock, done };
}
/** Headers shaped like a door call's (the signature isn't checked until the body is in). */
const shaped = (o: { link?: string; from?: string } = {}) => ({
  "x-bwos-at": String(Date.now()), "x-bwos-nonce": mc.newId(16), "x-bwos-sig": "A".repeat(86),
  ...(o.link && { "x-bwos-link": o.link }), ...(o.from && { "x-forwarded-for": o.from }),
});

test("G1: a failure nobody signed destroys nothing: the link, its queue and the locked notes that came in stay", async () => {
  const lee = standIn("Lee"), mallory = standIn("Mallory"), lk = mc.newId();
  let phase: "good" | "bad" = "good", turn = 0, note: mc.Envelope | null = null;
  const fake = await fakeHost(lee, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (phase === "good") {
      if (k.path === "/inbox") {
        note ??= sealedFor(fake, lee, lk, 1, { kind: "locked", label: "Wi-Fi", secret: "made-up-pass-1", opens: 1, expiresAt: Date.now() + HOUR });
        return k.body.after < 1 ? say(200, { state: "active", q: Q, items: [{ seq: 1, env: note }], floor: 0, top: 1 }) : say(200, { state: "active", q: Q, items: [], floor: 1, top: 1 }, { delay: 300 });
      }
      return say(200, { state: "active" });
    }
    // what someone between the two could say: unsigned endings, another card's, a server error, nonsense
    const bad = [() => say(200, { state: "ended" }, { unsigned: true }), () => say(410, { state: "refused" }, { by: mallory }),
      () => say(500, { error: "boom" }, { unsigned: true }), () => say(200, { state: "unknown" }, { unsigned: true })];
    bad[turn++ % bad.length]();
  });
  try {
    const j = await joinFake(sam, fake, lee);
    assert.equal(j.status, 200, JSON.stringify(j.data));
    const got = await until(() => thread(sam, lk), (t) => t.items?.some((i: any) => i.kind === "locked"), "the locked note to come in");
    assert.equal(got.items.find((i: any) => i.kind === "locked").locked.state, "sealed");
    phase = "bad";
    const msg = (await sam.api.post(`/os/api/messages/people/${lk}/text`, { text: "Still here?" })).data.item.id;
    await until(() => turn, (n) => n >= 8, "a run of answers nobody signed");
    const p = await person(sam, lk);
    assert.equal(p.state, "active", "the link stays on");
    assert.ok(outFile(sam, lk).items.some((o: any) => o.msg === msg), "the queue keeps the message");
    assert.equal((await item(sam, lk, msg)).out.state, "queued");
    assert.equal((await thread(sam, lk)).items.find((i: any) => i.kind === "locked").locked.state, "sealed", "the locked note is still there to open");
    assert.ok(readdirSync(join(sam.data, "messages")).includes(`locked-${lk}.json`), "and its value is still on disk");
  } finally {
    fake.close();
    await sam.api.del(`/os/api/messages/people/${lk}?forget=1`);
  }
});

test("G2: the caller keeps the host's hourly allowance, and backs off when the host answers with nothing new", async () => {
  // five waiting for Sam on one link; Sam's OS takes three an hour on a link (this test's allowance)
  const ray = standIn("Ray"), lk = mc.newId(), five: mc.Envelope[] = [];
  let inboxCalls = 0;
  const fake = await fakeHost(ray, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") {
      inboxCalls++;
      if (!five.length) for (let n = 1; n <= 5; n++) five.push(sealedFor(fake, ray, lk, n, { kind: "text", text: `Number ${n}` }));
      const items = five.map((env, i) => ({ seq: i + 1, env })).filter((x) => x.seq > k.body.after);
      return items.length ? say(200, { state: "active", q: Q, items, floor: 0, top: 5 }) : say(200, { state: "active", q: Q, items: [], floor: 0, top: 5 }, { delay: 300 });
    }
    say(200, { state: "active" });
  });
  // and a host that answers at once with nothing, every time
  const ivy = standIn("Ivy"), lk2 = mc.newId();
  let idle = 0;
  const quick = await fakeHost(ivy, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk2 });
    if (k.path === "/inbox") { idle++; return say(200, { state: "active", q: Q, items: [], floor: 0, top: 0 }); }
    say(200, { state: "active" });
  });
  try {
    assert.equal((await joinFake(sam, fake, ray)).status, 200);
    await until(() => thread(sam, lk), (t) => t.items?.length >= 3, "three to come in");
    const calls = inboxCalls;
    await sleep(1500);
    assert.equal((await thread(sam, lk)).items.length, 3, "only the hour's allowance is taken");
    assert.equal(linksFile(sam).links.find((l: any) => l.id === lk).cursor, 3, "and the place stays at the last one taken: the rest are asked for again later");
    assert.ok(inboxCalls - calls <= 6, `and it waits for the allowance, not asking again and again (${inboxCalls - calls} calls in 1.5 s)`);

    assert.equal((await joinFake(sam, quick, ivy)).status, 200);
    await until(() => person(sam, lk2), (p) => p?.state === "active", "active");
    const from = idle;
    await sleep(2000);
    assert.ok(idle - from <= 20, `an answer with nothing new, at once, means waiting before the next call (${idle - from} calls in 2 s)`);
  } finally {
    fake.close(); quick.close();
    await sam.api.del(`/os/api/messages/people/${lk}?forget=1`);
    await sam.api.del(`/os/api/messages/people/${lk2}?forget=1`);
  }
});

test("G2: the caller keeps the folder's size limit too: past it, nothing more is taken", async () => {
  const pat = await side("Pat", { BWOS_MESSAGES_QUOTA: "1" });
  const ula = standIn("Ula"), lk = mc.newId();
  const fake = await fakeHost(ula, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") {
      const env = sealFrom(ula, { link: lk, toFp: mc.fp(fake.state.samSign), toBox: fake.state.samBox!, n: 1, fields: { kind: "text", text: "Is there room?" } });
      return k.body.after < 1 ? say(200, { state: "active", q: Q, items: [{ seq: 1, env }], floor: 0, top: 1 }) : say(200, { state: "active", q: Q, items: [], floor: 0, top: 1 }, { delay: 300 });
    }
    say(200, { state: "active" });
  });
  try {
    assert.equal((await joinFake(pat, fake, ula)).status, 200);
    await until(() => person(pat, lk), (p) => p?.state === "active", "active");
    await sleep(1500);
    assert.equal((await thread(pat, lk)).items.length, 0, "the folder is past its size: nothing comes in");
    assert.equal(linksFile(pat).links.find((l: any) => l.id === lk).cursor, 0, "and nothing is skipped: it's asked for again once there's room");
  } finally { fake.close(); await stop(pat.srv); }
});

test("G2: a receipt for archived messages reads only the page that holds them, never every page", async () => {
  const kai = standIn("Kai");
  const { link: kl, pin, hostBox } = await linkedTo(robin, kai);
  const ids: string[] = [];
  for (let n = 1; n <= 40; n++) ids.push((await robin.api.post(`/os/api/messages/people/${kl}/text`, { text: `Note ${n}` })).data.item.id);
  const pages = readdirSync(join(robin.data, "messages")).filter((f) => f.startsWith(`thread-${kl}.older-`)).sort();
  assert.ok(pages.length >= 3, `the thread has archived pages (${pages.length})`);
  // the oldest page can't be read: a receipt that reads it fails. One naming a message on another page, plus 499 this
  // OS never sent, must not need it.
  const first = join(robin.data, "messages", `thread-${kl}.older-1.json`), kept = readFileSync(first);
  const onPage2 = JSON.parse(readFileSync(join(robin.data, "messages", `thread-${kl}.older-2.json`), "utf8")).items[0].id as string;
  writeFileSync(first, "not what Messages wrote");
  try {
    const unknown = Array.from({ length: 499 }, () => mc.newId());
    const env = sealFrom(kai, { link: kl, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "receipt", what: "read", ids: [onPage2, ...unknown] } });
    const sent = await call(robin.box.base, "/send", { sign: kai.sign, link: kl }, { box: kai.boxKey, envs: [env] });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.deepEqual(sent.data.results, [{ id: env.id, ok: true }]);
    const page2 = JSON.parse(readFileSync(join(robin.data, "messages", `thread-${kl}.older-2.json`), "utf8"));
    assert.ok(page2.items.find((i: any) => i.id === onPage2).out.readAt, "the archived message is marked read");
  } finally { writeFileSync(first, kept); }
});

test("G3: opening a thread fetches no link; Show preview does, and keeps it inside Messages' own folder", async () => {
  const lia = standIn("Lia");
  const { link: ll, pin, hostBox } = await linkedTo(robin, lia);
  // a made-up address on this machine: the link preview code refuses it without anything leaving, and writes down that
  // it tried (which is what this test looks for)
  const url = "http://127.0.0.1:9/robin-opened-this";
  const env = sealFrom(lia, { link: ll, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "text", text: `Have a look: ${url}` } });
  assert.equal((await call(robin.box.base, "/send", { sign: lia.sign, link: ll }, { box: lia.boxKey, envs: [env] })).status, 200);
  const t = await thread(robin, ll);
  assert.deepEqual(t.previews, {}, "no preview comes with the thread");
  await sleep(1500);
  const where = () => holding(robin.data, "robin-opened-this").map((p) => p.slice(robin.data.length + 1));
  assert.ok(where().every((p) => p.startsWith("messages/")), `nothing outside Messages' folder knows the link: ${where().join(", ")}`);
  // Show preview: only an address that's in that message
  const other = await robin.api.post(`/os/api/messages/people/${ll}/items/${env.id}/preview`, { url: "http://127.0.0.1:9/not-in-it" });
  assert.equal(other.status, 400);
  const shown = await robin.api.post(`/os/api/messages/people/${ll}/items/${env.id}/preview`, { url });
  assert.equal(shown.status, 200, JSON.stringify(shown.data));
  assert.equal(shown.data.preview.url, url);
  assert.ok(shown.data.preview.error, "this one can't be fetched (it's on this machine), and says so");
  assert.ok(where().every((p) => p.startsWith("messages/")), `the preview is kept in Messages' folder only: ${where().join(", ")}`);
  assert.ok(where().includes("messages/previews.json"));
  let shared: string[] = [];
  try { shared = readdirSync(join(robin.data, "previews")); } catch { /* not made */ }
  assert.deepEqual(shared, [], "and no picture in the shared preview folder");
  assert.equal((await thread(robin, ll)).previews[url]?.url, url, "the thread shows a preview once it was asked for");
});

const BACKUP = resolve(import.meta.dirname, "..", "deploy", "snapshots", "os-data-backup.sh");
test("G5: the backup script leaves out unopened locked notes, a half-done save and Messages' temporary files", { skip: !existsSync(BACKUP) && "the backup script isn't in this checkout (the public copy)" }, () => {
  const script = readFileSync(BACKUP, "utf8");
  for (const p of ["messages/locked-*.json", "messages/journal.json", "messages/.tmp-*"]) assert.ok(script.includes(`--exclude='${p}'`), p);
});

test("G7: a door body has a time limit and a limit at once from one address; one that isn't JSON is a wrong try", async () => {
  // a body that never comes: answered and closed after the time limit (800 ms here), not held open
  const one = slow(robin.box.base, DOOR + "/link", shaped({ from: "203.0.113.8" }), 5000, "{");
  const two = slow(robin.box.base, DOOR + "/link", shaped({ from: "203.0.113.8" }), 5000, "{");
  await sleep(150);
  // a third from the same address while two are still coming in: refused at once
  const t0 = Date.now(), third = await slow(robin.box.base, DOOR + "/link", shaped({ from: "203.0.113.8" }), 5000, "{").done;
  assert.ok(Date.now() - t0 < 600, `refused at once (${Date.now() - t0} ms)`);
  assert.equal(third.status, 429);
  const a = await one.done, b = await two.done;
  for (const r of [a, b]) { assert.ok(r.ms < 3000, `closed after its time (${r.ms} ms)`); assert.equal(r.status, 408); }
  // a refused link's big body isn't read at all: a send to a link that isn't on is refused before it comes, plainly
  // (nothing is signed before the call is proved; the caller hears where the link stands from its signed inbox)
  const zed = standIn("Zed");
  const { link: zl } = await linkedTo(robin, zed, { accept: false });
  assert.equal((await robin.api.post(`/os/api/messages/people/${zl}/refuse`)).status, 200);
  const big = await slow(robin.box.base, DOOR + "/send", shaped({ link: zl, from: "203.0.113.9" }), 900_000).done;
  assert.ok(big.ms < 500, `answered before the body (${big.ms} ms)`);
  assert.equal(big.status, 401);
  // a knock whose body isn't JSON is a wrong try (its card can't be checked, so the answer is the plain refusal): ten
  // of them, and the address waits
  for (let i = 0; i < 10; i++) {
    const r = await call(robin.box.base, "/link", { sign: zed.sign, link: null }, {}, { raw: "{not json", headers: { "x-forwarded-for": "203.0.113.10" } });
    assert.equal(r.status, 401);
    assert.equal(r.signed, false);
  }
  const locked = await call(robin.box.base, "/link", { sign: zed.sign, link: null }, {}, { raw: "{not json", headers: { "x-forwarded-for": "203.0.113.10" } });
  assert.equal(locked.status, 429);
  assert.match(locked.data.error, /Too many wrong tries/);
});

test("G8: switching off stops a body on its way and a join waiting on the other OS", async () => {
  // Sam has an identity (G1, G2 linked it), so its door is there; a body that never comes is cut off by the switch
  const s = slow(sam.box.base, DOOR + "/link", shaped(), 5000, "{");
  await sleep(200);
  assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
  const r = await s.done;
  assert.ok(r.ms < 2000, `closed when Messages went off (${r.ms} ms)`);
  assert.equal((await sam.api.put("/os/api/features", { messages: true })).status, 200);
  // a join whose answer is slow: switched off meanwhile, it stops and keeps nothing
  const joe = standIn("Joe"), lk = mc.newId();
  const fake = await fakeHost(joe, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk }, { delay: 6000 });
    say(200, { state: "active" });
  });
  try {
    const t0 = Date.now(), going = joinFake(sam, fake, joe);
    await sleep(500);
    assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
    const j = await going;
    assert.ok(Date.now() - t0 < 2500, `the join stopped when Messages went off (${Date.now() - t0} ms)`);
    assert.notEqual(j.status, 200);
    assert.ok(!linksFile(sam).links.some((l: any) => l.id === lk), "and nothing was kept");
  } finally {
    fake.close();
    await sam.api.put("/os/api/features", { messages: true });
  }
});

test("round 2 G1: switching off stops what was asked before it, whatever comes after: a join mid-lookup, a change mid-body", async () => {
  // Sam again, with the address check of a join taking its time (a test hook: the lookup of a name can take seconds)
  await stop(sam.srv);
  sam.srv = await start(sam.box, { ...sam.env, BWOS_MESSAGES_LOOKUP_MS: "1500" });
  const ira = standIn("Ira"), lk = mc.newId();
  const links = () => { try { return linksFile(sam); } catch { return { links: [], invites: [] }; } }; // (none yet, run alone)
  const fake = await fakeHost(ira, (k, say) => k.path === "/link" ? say(200, { state: "waiting", link: lk }) : say(200, { state: "active" }));
  try {
    // switched off while the join looks the address up, and on again before the lookup is done: it still stops
    const going = joinFake(sam, fake, ira);
    await sleep(400);
    assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
    assert.equal((await sam.api.put("/os/api/features", { messages: true })).status, 200);
    const j = await going;
    assert.equal(j.status, 409, JSON.stringify(j.data));
    assert.match(j.data.error, /switched off/);
    assert.equal(fake.state.calls.length, 0, "nothing was sent to the other OS");
    assert.ok(!links().links.some((l: any) => l.id === lk), "and nothing was kept");
    // an owner change whose body is still on its way when Messages goes off (and on again): nothing is changed
    const receipts = async () => (await sam.api.get("/os/api/messages")).data.settings.receipts;
    const had = await receipts(), rest = JSON.stringify({ receipts: !had }).slice(1);
    const s = slow(sam.box.base, "/os/api/messages/settings", { cookie: `bwos=${TOKEN}` }, 1 + rest.length, "{", "PUT");
    await sleep(300);
    assert.equal((await sam.api.put("/os/api/features", { messages: false })).status, 200);
    assert.equal((await sam.api.put("/os/api/features", { messages: true })).status, 200);
    s.sock.write(rest);
    const r = await s.done;
    assert.equal(r.status, 409, "refused: it was asked before Messages went off");
    assert.equal(await receipts(), had, "nothing was changed");
  } finally {
    fake.close();
    await stop(sam.srv);
    sam.srv = await start(sam.box, sam.env);
  }
});

test("round 2 G2: a storage error after an answer never takes the OS down, and the work is carried on once it can save", async () => {
  // the host sends something Sam's OS can't use; Sam says so at once (an ack carrying the refusal), and its Messages
  // folder can't be written just as that ack's answer comes back
  const pia = standIn("Pia"), lk = mc.newId(), dir = join(sam.data, "messages");
  let acks = 0;
  const fake = await fakeHost(pia, (k, say) => {
    if (k.path === "/link") return say(200, { state: "waiting", link: lk });
    if (k.path === "/inbox") {
      return k.body.after < 1 ? say(200, { state: "active", q: Q, items: [{ seq: 1, env: sealedFor(fake, pia, lk, 1, { kind: "not-a-kind" }) }], floor: 0, top: 1 })
        : say(200, { state: "active", q: Q, items: [], floor: 1, top: 1 }, { delay: 300 });
    }
    if (k.path === "/ack") { if (++acks === 1) chmodSync(dir, 0o500); return say(200, { state: "active", q: Q, floor: 1 }); }
    say(200, { state: "active" });
  });
  try {
    assert.equal((await joinFake(sam, fake, pia)).status, 200);
    await until(async () => acks, (n) => n >= 1, "Sam's OS to say at once what it couldn't use");
    await sleep(1500);
    assert.deepEqual([sam.srv.exitCode, sam.srv.signalCode], [null, null], "Sam's OS is still running");
    assert.equal((await sam.api.get("/os/api/messages")).status, 200, "and answering");
    chmodSync(dir, 0o700);
    // once it can save again, the refusal the host took is let go (the carrying went on)
    await until(() => linksFile(sam).links.find((l: any) => l.id === lk), (l) => l && !(l.refused ?? []).length, "the refusal to be taken");
  } finally {
    chmodSync(dir, 0o700);
    fake.close();
    // (an OS that went down is started again for the tests after this one)
    if (sam.srv.exitCode !== null || sam.srv.signalCode !== null) sam.srv = await start(sam.box, sam.env);
    await sam.api.del(`/os/api/messages/people/${lk}?forget=1`);
  }
});

test("G9: an invite into the owner's own network needs a yes, with the address shown", async () => {
  const una = standIn("Una"), lk = mc.newId();
  const fake = await fakeHost(una, (k, say) => k.path === "/link" ? say(200, { state: "waiting", link: lk }) : say(200, { state: "active" }));
  try {
    const host = new URL(fake.url).host;
    const asked = await joinFake(sam, fake, una, {});
    assert.equal(asked.status, 409, JSON.stringify(asked.data));
    assert.equal(asked.data.confirm, "local");
    assert.equal(asked.data.host, host);
    assert.equal(asked.data.error, `This invite points at an address on your own network: ${host}. Only continue if you expect that.`);
    assert.equal(fake.state.calls.length, 0, "nothing was sent before the yes");
    // round 2 F1: the yes names the address it was asked about; a bare yes, or one for another address, is asked again
    const code = encode({ v: 1, url: fake.url, token: mc.b64u(randomBytes(32)), card: una.card });
    for (const local of [true, "192.168.50.20:4100", host.toUpperCase() + "0", "yes"]) {
      const r = await sam.api.post("/os/api/messages/join", { code, local });
      assert.equal(r.status, 409, `${JSON.stringify(local)}: ${JSON.stringify(r.data)}`);
      assert.deepEqual([r.data.confirm, r.data.host], ["local", host]);
    }
    assert.equal(fake.state.calls.length, 0, "nothing was sent for a yes to another address");
    const yes = await joinFake(sam, fake, una, { local: true });
    assert.equal(yes.status, 200, JSON.stringify(yes.data));
  } finally {
    fake.close();
    await sam.api.del(`/os/api/messages/people/${lk}?forget=1`);
  }
});

test("round 2 F2: an address not confirmed as the owner's own goes only to the public internet, private IPv4 tucked inside IPv6 included", async () => {
  const una = standIn("Ula");
  // written straight in the invite: no lookup happens, so the address itself is checked before anything is sent
  for (const url of ["https://[64:ff9b::a00:1]:4100", "https://[2002:a00:1::1]", "https://[2001:0:a00:1::1]", "https://198.18.0.1", "https://192.0.2.10", "https://[fec0::1]"]) {
    const t0 = Date.now();
    const r = await sam.api.post("/os/api/messages/join", { code: encode({ v: 1, url, token: mc.b64u(randomBytes(32)), card: una.card }) });
    assert.equal(r.status, 400, `${url}: ${JSON.stringify(r.data)}`);
    assert.match(r.data.error, /is an address this OS never calls/, url);
    assert.ok(Date.now() - t0 < 2_000, `${url}: refused at once, not tried`);
  }
  // and a name's addresses, when the socket connects: the strict check, not just "not the owner's own"
  const strict = fencedLookup(((_h: string, _o: unknown, cb: (e: Error | null, a: { address: string; family: number }[]) => void) => cb(null, [{ address: "64:ff9b::a00:1", family: 6 }])) as any, { publicOnly: true });
  const said = await new Promise<Error | null>((res) => strict("os.example.com", { all: true }, (e: Error | null) => res(e)));
  assert.ok(said, "a name that resolves to a private IPv4 inside NAT64 is refused");
});

test("G10: a control message older than the last one applied changes nothing", async () => {
  const vic = standIn("Vic");
  const { link: vl, pin, hostBox } = await linkedTo(robin, vic);
  const as = { sign: vic.sign, link: vl };
  const ctl = (n: number, on: boolean) => sealFrom(vic, { link: vl, toFp: mc.fp(pin), toBox: hostBox, n, fields: { kind: "control", what: "receipts", on } });
  assert.equal((await call(robin.box.base, "/send", as, { box: vic.boxKey, envs: [ctl(10, false)] })).status, 200);
  assert.equal((await person(robin, vl)).theirReceipts, false);
  // an older one (its counter lower) arriving after: changes nothing
  const late = await call(robin.box.base, "/send", as, { box: vic.boxKey, envs: [ctl(5, true)] });
  assert.equal(late.status, 200);
  assert.equal((await person(robin, vl)).theirReceipts, false, "receipts stay as the newest control said");
  assert.equal((await call(robin.box.base, "/send", as, { box: vic.boxKey, envs: [ctl(11, true)] })).status, 200);
  assert.equal((await person(robin, vl)).theirReceipts, true, "a newer one does");
});

test("G12: Messages needs a sign-in: on an OS that asks nobody to sign in it can't be switched on", async () => {
  const noel = await side("Noel", { BWOS_TOKEN: "", BWOS_USERS: "" });
  try {
    const f = await noel.api.get("/os/api/features");
    assert.ok(f.data.absent.includes("messages"), JSON.stringify(f.data.absent));
    const on = await noel.api.put("/os/api/features", { messages: true });
    assert.equal(on.status, 409);
    assert.match(on.data.error, /Set up a sign-in for this OS first/i);
    assert.equal((await noel.api.get("/os/api/messages")).status, 404);
  } finally { await stop(noel.srv); }
});

// (last: it moves Robin's clock on)
test("G6: a box key must be fresh: a first knock's within days, a locked note's within 8, anything's within its life", async () => {
  // a first knock bringing a box key made 9 days ago, or one dated ahead, is refused
  for (const at of [Date.now() - 9 * DAY, Date.now() + HOUR]) {
    const old = standIn("Old", at);
    const raw = decode((await robin.api.post("/os/api/messages/invites", { url: robin.box.base })).data.code);
    const r = await call(robin.box.base, "/link", { sign: old.sign, link: null }, { token: raw.token, card: old.card, box: old.boxKey });
    assert.equal(r.status, 400, `a box key made at ${new Date(at).toISOString()}: ${JSON.stringify(r.data)}`);
  }
  const gus = standIn("Gus");
  const { link: gl, pin } = await linkedTo(robin, gus);
  await robin.api.post(`/os/api/messages/people/${gl}/check`, { match: true });
  let shift = 0;
  const later = async (days: number) => {
    shift = days * DAY;
    await stop(robin.srv);
    robin.srv = await start(robin.box, { ...robin.env, NODE_OPTIONS: `--import=${resolve(import.meta.dirname, "clock-on.ts")}`, BWOS_TEST_CLOCK_SHIFT: String(shift) });
  };
  const as = { sign: gus.sign, link: gl };
  // nine days on, nothing heard from Gus's OS: a locked note isn't sealed for its old key; a text still is
  await later(9);
  const lockedTry = await robin.api.post(`/os/api/messages/people/${gl}/locked`, { label: "Alarm", secret: "made-up-code-9" });
  assert.equal(lockedTry.status, 409, JSON.stringify(lockedTry.data));
  assert.match(lockedTry.data.error, /Waiting for their OS to come back/);
  const text9 = (await robin.api.post(`/os/api/messages/people/${gl}/text`, { text: "Nine days on." })).data.item;
  assert.equal(text9.out.state, "queued");
  assert.ok(!text9.out.waiting);
  // thirty-eight days on: past the key's life, nothing is sealed for it; the message waits, and says so
  await later(38);
  const text38 = (await robin.api.post(`/os/api/messages/people/${gl}/text`, { text: "Thirty-eight days on." })).data.item;
  assert.equal(text38.out.state, "queued");
  assert.equal(text38.out.waiting, true, "it waits for their OS to come back");
  const waitingNow = outFile(robin, gl).items.find((o: any) => o.msg === text38.id);
  assert.ok(waitingNow && !waitingNow.env, "nothing sealed for the old key");
  const before = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0 }, { at: Date.now() + shift });
  assert.ok(!before.data.items.some((i: any) => i.env.id === text38.id), "it isn't handed over yet");
  // Gus's OS comes back with a new box key: the message is sealed for it and goes
  const fresh = mc.boxPair(), freshKey = mc.signBox(gus.sign, { id: mc.newId(12), pub: fresh.pub, createdAt: Date.now() + shift });
  const back = await call(robin.box.base, "/inbox", as, { after: 0, wait: 0, box: freshKey, n: 1 }, { at: Date.now() + shift });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  const envNow = back.data.items.find((i: any) => i.env.id === text38.id)?.env ?? (await call(robin.box.base, "/inbox", as, { after: 0, wait: 0, box: freshKey, n: 1 }, { at: Date.now() + shift })).data.items.find((i: any) => i.env.id === text38.id)?.env;
  assert.ok(envNow, "handed over once their OS is back");
  const body = JSON.parse(mc.open(mc.envelopeOf(envNow)!, (id) => (id === freshKey.id ? fresh : null), pin).body.toString("utf8"));
  assert.equal(body.text, "Thirty-eight days on.");
  assert.ok(!(await item(robin, gl, text38.id)).out.waiting, "and it no longer says it waits");
});
