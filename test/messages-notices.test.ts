// Messages' notices (docs/MESSAGES.md, "Notices"; the fix list's section E): a notice says who and what kind, never a
// word of the message (the notice store sits outside Messages' private folder, a phone shows it on the lock screen, and a
// typed password can slip past pattern redaction); a request that carries an Authorization header never sees one, cookie
// or not; and the owner's phone gets them through the sealed push bridge. A throwaway OS and a stand-in; all made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as mc from "../server/messages-crypto.ts";
import { AGENT_KEY, start, stop, TOKEN } from "./helpers.ts";
import { call, CALLER, FAMILY, holding, linkedTo, notes, sealFrom, side, sleep, standIn, thread, until, VIEWER, type Side } from "./messages-kit.ts";
import { browser, decrypt, fakePush } from "./push-fake.ts";

let robin: Side;
before(async () => { robin = await side("Robin"); });
after(async () => { if (robin?.srv) await stop(robin.srv); });

test("E2: a notice says who sent what kind of thing, never a word of it", async () => {
  const kit = standIn("Kit");
  const { link: kl, pin, hostBox } = await linkedTo(robin, kit);
  const as = { sign: kit.sign, link: kl };
  // Robin asks Kit something, so Kit's OS can answer it
  const ask = (await robin.api.post(`/os/api/messages/people/${kl}/ask`, { title: "Shall I book the room?" })).data.item.id;
  let n = 0;
  const seal = (fields: Record<string, unknown>) => sealFrom(kit, { link: kl, toFp: mc.fp(pin), toBox: hostBox, n: ++n, fields });
  const envs = [
    seal({ kind: "text", text: "The door code is made-up-4821, see you at six" }),
    seal({ kind: "locked", label: "Bank login for the made-up account", secret: "made-up-secret-77", opens: 1, expiresAt: Date.now() + 3_600_000 }),
    seal({ kind: "ask", title: "Can I borrow the made-up drill?", choices: ["Approve", "Not yet"] }),
    seal({ kind: "answer", ask, choice: "Approve", line: "Yes, the made-up room 12" }),
  ];
  const sent = await call(robin.box.base, "/send", as, { box: kit.boxKey, envs });
  assert.deepEqual(sent.data.results.map((r: any) => r.ok), [true, true, true, true], JSON.stringify(sent.data));
  const got = await until(async () => (await notes(robin)).filter((x: any) => !/wants to connect/.test(x.title)), (ns) => ns.length >= 4, "four notices");
  const titles = got.map((x: any) => x.title).sort();
  assert.deepEqual(titles, ["Kit answered", "Kit is asking for an OK", "Kit sent a locked note", "New message from Kit"].sort());
  assert.ok(got.every((x: any) => x.body === ""), `no notice has a body: ${JSON.stringify(got.map((x: any) => x.body))}`);
  // nothing the messages said is anywhere outside Messages' own folder (the notices' database included)
  await sleep(300);
  for (const word of ["made-up-4821", "Bank login", "made-up drill", "made-up room", "book the room"]) {
    const outside = holding(robin.data, word).map((p) => p.slice(robin.data.length + 1)).filter((p) => !p.startsWith("messages/"));
    assert.deepEqual(outside, [], `"${word}" outside Messages: ${outside.join(", ")}`);
  }
  assert.equal((await thread(robin, kl)).items.length, 5, "(the messages themselves are all there)");
});

test("E3: a request carrying an Authorization header never gets a Messages notice, cookie or not", async () => {
  const lee = standIn("Lee");
  const { link: ll, pin, hostBox } = await linkedTo(robin, lee);
  const env = sealFrom(lee, { link: ll, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "text", text: "Hello" } });
  await call(robin.box.base, "/send", { sign: lee.sign, link: ll }, { box: lee.boxKey, envs: [env] });
  await until(() => notes(robin), (ns) => ns.some((x: any) => x.title === "New message from Lee"), "the notice");
  const keyed = { authorization: `Bearer ${AGENT_KEY}` };
  for (const headers of [keyed, { ...keyed, cookie: `bwos=${TOKEN}` }]) {
    const r = await fetch(robin.box.base + "/os/api/notify?limit=200", { headers });
    const items = r.ok ? ((await r.json()) as any).items ?? [] : [];
    assert.ok(!items.some((x: any) => x.category === "messages"), `${Object.keys(headers).join(" + ")}: ${r.status} ${JSON.stringify(items.map((x: any) => x.title))}`);
  }
  // nor the live stream: a new message's notice never comes down a stream opened with a key
  const ac = new AbortController();
  const heard: string[] = [];
  const s = await fetch(robin.box.base + "/os/api/notify/stream?tab=e3", { headers: { ...keyed, cookie: `bwos=${TOKEN}` }, signal: ac.signal }).catch(() => null);
  const reading = (async () => {
    if (!s?.ok || !s.body) return;
    const dec = new TextDecoder();
    try { for await (const chunk of s.body as any) heard.push(dec.decode(chunk)); } catch { /* stopped */ }
  })();
  await sleep(300);
  const env2 = sealFrom(lee, { link: ll, toFp: mc.fp(pin), toBox: hostBox, n: 2, fields: { kind: "text", text: "Hello again" } });
  await call(robin.box.base, "/send", { sign: lee.sign, link: ll }, { box: lee.boxKey, envs: [env2] });
  await sleep(800);
  ac.abort();
  await reading;
  assert.ok(!heard.join("").includes("Lee"), `nothing of it came down a keyed stream: ${heard.join("").slice(0, 300)}`);
});

test("round 2 E: Messages notices and their count need the owner's own sign-in: an OS restarted with sign-in off shows none", async () => {
  const ana = standIn("Ana");
  const { link: al, pin, hostBox } = await linkedTo(robin, ana);
  let n = 0;
  const seal = (fields: Record<string, unknown>) => sealFrom(ana, { link: al, toFp: mc.fp(pin), toBox: hostBox, n: ++n, fields });
  const sent = await call(robin.box.base, "/send", { sign: ana.sign, link: al }, { box: ana.boxKey, envs: [seal({ kind: "locked", label: "Made-up gate", secret: "made-up-gate-1", opens: 1, expiresAt: Date.now() + 3_600_000 }), seal({ kind: "ask", title: "Made-up question?", choices: ["Approve", "Not yet"] })] });
  assert.deepEqual(sent.data.results.map((r: any) => r.ok), [true, true]);
  const ours = (ns: any[]) => ns.filter((x) => x.category === "messages" && ["Ana sent a locked note", "Ana is asking for an OK"].includes(x.title));
  await until(() => notes(robin), (ns) => ours(ns).length === 2, "Ana's two notices");
  // the same OS, started again with nobody asked to sign in (the person at the keyboard counts as the owner)
  await stop(robin.srv);
  const open = { ...robin.env, BWOS_TOKEN: "", BWOS_USERS: "" };
  robin.srv = await start(robin.box, open);
  try {
    const bare = async (path: string, init: RequestInit = {}) => { const r = await fetch(robin.box.base + path, init); return { status: r.status, data: await r.json() as any }; };
    const before = await bare("/os/api/notify?limit=200");
    assert.equal(before.status, 200);
    assert.deepEqual(before.data.items.filter((x: any) => x.category === "messages"), [], "no Messages notice in the list");
    const others = before.data.items.length;
    assert.equal(before.data.total, others, "nor in the total");
    assert.equal(before.data.unread, before.data.items.filter((x: any) => !x.readAt).length, "nor in the unread count");
    // the live channel's count says the same
    const ac = new AbortController();
    const s = await fetch(robin.box.base + "/os/api/notify/stream?tab=round2e", { signal: ac.signal });
    const dec = new TextDecoder();
    let heard = "";
    for await (const chunk of s.body as any) { heard += dec.decode(chunk); if (heard.includes("event: hello")) break; }
    ac.abort();
    assert.equal(JSON.parse(heard.split("event: hello\ndata: ")[1].split("\n")[0]).unread, before.data.unread);
    // marking everything read or clearing everything from here leaves them as they were
    assert.equal((await bare("/os/api/notify/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) })).status, 200);
    assert.equal((await bare("/os/api/notify/clear", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) })).status, 200);
  } finally { await stop(robin.srv); }
  // signed in again: the owner has them, still unread
  robin.srv = await start(robin.box, robin.env);
  const back = ours(await notes(robin));
  assert.equal(back.length, 2, JSON.stringify(back));
  assert.ok(back.every((x: any) => x.readAt === null), "still unread");
});

test("round 2 H1: with Crew and Notifications both off, the owner's live channel still carries Messages", async () => {
  const bo = standIn("Bo");
  const { link: bl, pin, hostBox } = await linkedTo(robin, bo);
  assert.equal((await robin.api.put("/os/api/features", { crew: false, notifications: false })).status, 200);
  const ac = new AbortController();
  try {
    const s = await fetch(robin.box.base + "/os/api/notify/stream?tab=round2h1", { headers: { cookie: `bwos=${TOKEN}` }, signal: ac.signal });
    assert.equal(s.status, 200, "the channel opens for Messages alone");
    let heard = "";
    const reading = (async () => { try { for await (const chunk of s.body as any) heard += new TextDecoder().decode(chunk); } catch { /* stopped */ } })();
    await sleep(300);
    const env = sealFrom(bo, { link: bl, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "text", text: "Live with everything else off" } });
    assert.equal((await call(robin.box.base, "/send", { sign: bo.sign, link: bl }, { box: bo.boxKey, envs: [env] })).status, 200);
    await until(async () => heard, (h) => h.includes("event: messages"), "a Messages event on the channel");
    assert.ok(!heard.includes("Live with everything else off"), "(an event says which person, never a word)");
    ac.abort();
    await reading;
  } finally {
    ac.abort();
    assert.equal((await robin.api.put("/os/api/features", { crew: true, notifications: true })).status, 200);
  }
});

test("fix pass 3 A3: only the owner's own sign-in adds a device for push, and a Messages notice is pushed to the owner's devices alone", async () => {
  const push = await fakePush();
  const pat = await side("Pat", { BWOS_PUSH_ANY: "1" });
  try {
    const base = pat.box.base, json = { "content-type": "application/json", origin: base };
    const add = (headers: Record<string, string>, name: string) =>
      fetch(base + "/os/api/notify/devices", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ name, subscription: browser(push.base, name).sub }) });
    for (const [who, token] of [["a view-only sign-in", VIEWER], ["a family sign-in", FAMILY], ["a caller sign-in", CALLER]]) {
      assert.equal((await add({ cookie: `bwos=${token}` }, "theirs")).status, 403, who);
    }
    const key = { authorization: `Bearer ${AGENT_KEY}` };
    assert.notEqual((await add(key, "agents")).status, 200, "an agent key alone");
    assert.equal((await add({ ...key, cookie: `bwos=${TOKEN}` }, "agents")).status, 403, "an agent key beside the owner's cookie");
    const own = browser(push.base, "owners");
    const r = await pat.api.post("/os/api/notify/devices", { name: "Owner's phone", subscription: own.sub });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    // nor can a key move, rename, test or remove the owner's device
    const moved = browser(push.base, "moved").sub;
    for (const [method, path, body] of [["POST", "/os/api/notify/devices/renew", { old: own.sub.endpoint, subscription: moved }], ["PATCH", `/os/api/notify/devices/${r.data.id}`, { name: "x" }],
      ["POST", `/os/api/notify/devices/${r.data.id}/test`, {}], ["DELETE", `/os/api/notify/devices/${r.data.id}`, undefined]] as const) {
      const res = await fetch(base + path, { method, headers: { ...json, ...key, cookie: `bwos=${TOKEN}` }, body: body ? JSON.stringify(body) : undefined });
      assert.equal(res.status, 403, `${method} ${path} with a key`);
    }
    assert.deepEqual((await pat.api.get("/os/api/notify/settings")).data.devices.map((d: any) => d.name), ["Owner's phone"], "the owner's device, and only it");
    // a Messages notice goes to that device, and saying only who and what kind
    const kit = standIn("Kit");
    const { link, pin, hostBox } = await linkedTo(pat, kit);
    await sleep(500);
    push.state.got = [];
    const env = sealFrom(kit, { link, toFp: mc.fp(pin), toBox: hostBox, n: 1, fields: { kind: "text", text: "The made-up gate code is 4471" } });
    await call(base, "/send", { sign: kit.sign, link }, { box: kit.boxKey, envs: [env] });
    const got = await push.take(1);
    assert.deepEqual(got.map((g) => g.path), ["/push/owners"], "pushed to the owner's device alone");
    const p = decrypt(got[0].body, own.ecdh, own.auth);
    assert.equal(p.title, "New message from Kit");
    assert.equal(p.category, "messages");
    assert.ok(!JSON.stringify(p).includes("4471"), "and not a word of it");
  } finally {
    await stop(pat.srv);
    await push.close();
  }
});
