// Notifications through the real server: owner-only routes (an agent key gets nowhere), devices over HTTP with a FAKE
// push service (Send test arrives encrypted, with TTL / Urgency; a 410 removes the device), the live channel a tab
// keeps open, and Jot: a reminder that fires, and a don't-forget not ticked off by its time, each raise one notification
// (a FAKE `hermes send` stands in for Discord, as in the Jot tests; the Jot clock is moved with BWOS_JOT_CLOCK).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { AGENT_KEY, TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { browser, checkVapid, decrypt, fakePush, sse } from "./push-fake.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, push: Awaited<ReturnType<typeof fakePush>>, hermesHome = "", clock = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 400)}`); await sleep(100); }
};
const notes = async () => (await api.get("/os/api/notify?limit=200")).data.items as any[];
const sent = () => (existsSync(join(hermesHome, "sent.log")) ? readFileSync(join(hermesHome, "sent.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

before(async () => {
  push = await fakePush();
  box = await sandbox();
  hermesHome = join(box.dir, "fake-hermes-home");
  mkdirSync(hermesHome, { recursive: true });
  clock = join(box.dir, "clock");
  writeFileSync(clock, "0");
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.jot = { remind: { via: "hermes", hermes: resolve(import.meta.dirname, "fixtures/fake-hermes.mjs"), hermesHome, to: "discord", everySeconds: 1, retrySeconds: 1, maxAttempts: 3 } };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_PUSH_ANY: "1", BWOS_JOT_CLOCK: clock });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); await push?.close(); });

test("Bruce-only: an agent key reaches no notification route, and there's no agent route to raise one", async () => {
  const agent = { authorization: `Bearer ${AGENT_KEY}` };
  for (const [method, path] of [["GET", "/os/api/notify"], ["GET", "/os/api/notify/stream"], ["GET", "/os/api/notify/settings"], ["POST", "/os/api/notify/devices"], ["POST", "/os/api/notify/read"]]) {
    const r = await fetch(box.base + path, { method, headers: { ...agent, "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
    assert.equal(r.status, 403, `${method} ${path}`);
  }
  const r = await fetch(`${box.base}/os/api/agent/notify`, { method: "POST", headers: { ...agent, "content-type": "application/json" }, body: JSON.stringify({ title: "hi Bruce" }) });
  assert.equal(r.status, 404, "agents can't push to Bruce's phone through the OS");
  // and a cross-site page can't use the owner's cookie to change anything
  const x = await fetch(`${box.base}/os/api/notify/read`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
  assert.equal(x.status, 403);
});

let phone: ReturnType<typeof browser>, phoneId = "";
test("a device over HTTP: added, its choices saved, Send test arrives encrypted with TTL / Urgency; a 410 removes it", async () => {
  const s = (await api.get("/os/api/notify/settings")).data;
  assert.equal(Buffer.from(s.publicKey, "base64url").length, 65);
  assert.deepEqual(s.categories.map((c: any) => [c.id, c.push]), [["approvals", "on"], ["reminders", "on"], ["crons", "failures"], ["studio", "on"], ["crew", "off"], ["projects", "pings"], ["system", "on"]]);
  assert.equal((await api.post("/os/api/notify/devices", { name: "x", subscription: { endpoint: "https://evil.example/push", keys: {} } })).status, 400);

  phone = browser(push.base, "phone");
  const r = await api.post("/os/api/notify/devices", { name: "Chrome on Android (app)", platform: "Android", subscription: phone.sub });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  phoneId = r.data.id;
  assert.equal((await api.patch(`/os/api/notify/devices/${phoneId}`, { prefs: { cats: { crew: "sometimes" } } })).status, 400);
  assert.equal((await api.patch(`/os/api/notify/devices/${phoneId}`, { name: "Pixel", prefs: { quiet: { on: false, from: "22:30" } } })).data.prefs.quiet.from, "22:30");

  const t = await api.post(`/os/api/notify/devices/${phoneId}/test`);
  assert.equal(t.data.ok, true, JSON.stringify(t.data));
  const [g] = await push.take(1);
  assert.equal(g.path, "/push/phone");
  assert.equal(g.headers.ttl, "86400");
  assert.equal(g.headers.urgency, "high");
  assert.equal(g.headers["content-type"], "application/octet-stream");
  checkVapid(g.headers, phone.sub.endpoint, s.publicKey);
  const p = decrypt(g.body, phone.ecdh, phone.auth);
  assert.equal(p.title, "Test from Baselyn OS");
  assert.equal(p.body, "Pixel gets notifications.");
  assert.equal(p.url, "/?view=settings&section=notifications");
  assert.equal((await api.get("/os/api/notify")).data.total, 0, "a test isn't kept in the bell");

  const gone = browser(push.base, "gone");
  const g2 = (await api.post("/os/api/notify/devices", { name: "Old iPad", subscription: gone.sub })).data;
  push.state.status["/push/gone"] = 410;
  const t2 = await api.post(`/os/api/notify/devices/${g2.id}/test`);
  assert.equal(t2.data.gone, true);
  await push.take(1);
  assert.deepEqual((await api.get("/os/api/notify/settings")).data.devices.map((d: any) => d.name), ["Pixel"]);
  assert.ok((await notes()).some((n) => n.title === "Old iPad stopped getting notifications"));
  await api.post("/os/api/notify/clear", { all: true });
});

test("a reminder that fires raises one notification (a Discord retry is the same one), live to open tabs and pushed", async () => {
  const tab = await sse(`${box.base}/os/api/notify/stream?tab=testtab01`, { cookie: `bwos=${TOKEN}` });
  assert.equal(tab.status, 200);
  assert.match(tab.type ?? "", /^text\/event-stream/);
  await until(() => tab.events, (e) => e.some((x) => x.event === "hello"));
  writeFileSync(join(hermesHome, "fail"), "1 1 Discord is having a moment"); // the first send fails and is retried
  const r = await api.post("/os/api/jot", { kind: "remind", text: "Call the bank about the wire", dueAt: new Date(Date.now() + 1200).toISOString() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await until(() => api.get("/os/api/jot?kind=remind"), (x) => x.data.items.find((i: any) => i.id === r.data.id)?.remind.status === "sent", 15_000);
  assert.equal(sent().filter((x: any) => x.text.includes("Call the bank")).length, 2, "Discord: a failed try and the retry");
  const mine = (await notes()).filter((n) => n.category === "reminders");
  assert.equal(mine.length, 1, "one notification for the reminder, not one per try");
  assert.deepEqual([mine[0].title, mine[0].body, mine[0].url, mine[0].urgency], ["Reminder", "Call the bank about the wire", "/?jot=remind", "high"]);
  const live = await until(() => tab.events, (e) => e.some((x) => x.event === "note"));
  assert.equal(live.filter((x) => x.event === "note").length, 1);
  assert.equal(live.find((x) => x.event === "note")!.data.id, mine[0].id);
  const [g] = await push.take(1);
  assert.equal(g.path, "/push/phone");
  assert.equal(decrypt(g.body, phone.ecdh, phone.auth).title, "Reminder");
  // reading it in one tab tells the others
  await api.post("/os/api/notify/read", { ids: [mine[0].id] });
  await until(() => tab.events, (e) => e.some((x) => x.event === "sync" && x.data.unread === 0));
  tab.close();
  await until(() => api.post("/os/api/notify/presence", { tab: "testtab01", focused: true, where: "jot" }), (r) => r.data.ok === false, 3000); // a closed tab is forgotten
});

test("a don't-forget not ticked off by its time raises one notification that day", async () => {
  const at = (iso: string) => writeFileSync(clock, String(Date.parse(iso) - Date.now()));
  at("2026-10-05T09:50:00-07:00");
  const r = await api.post("/os/api/jot", { kind: "dont-forget", text: "Vitamins", time: "10:00" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await sleep(1500);
  assert.equal((await notes()).filter((n) => n.title === "Don't forget").length, 0, "not before its time");
  at("2026-10-05T10:01:00-07:00");
  await until(() => sent(), (s) => s.some((x: any) => x.text.includes("Vitamins")), 15_000);
  const n = await until(notes, (l) => l.some((x) => x.title === "Don't forget"));
  const df = n.filter((x) => x.title === "Don't forget");
  assert.equal(df.length, 1);
  assert.equal(df[0].body, "Vitamins — not ticked off yet (by 10:00 AM)");
  assert.equal(df[0].url, "/?jot=dont-forget");
  assert.equal(df[0].urgency, "normal");
  await sleep(2500);
  assert.equal((await notes()).filter((x) => x.title === "Don't forget").length, 1, "still one");
  writeFileSync(clock, "0");
});
