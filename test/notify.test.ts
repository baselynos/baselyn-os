// Notifications, in process (server/notify.ts against a throwaway data dir): Web Push encryption against RFC 8291's own
// example, dedupe by key, pruning, read/unread, and per-device routing — a FAKE push service on loopback receives each
// push, and the test checks its TTL / Urgency / VAPID headers and decrypts the body with the device's private key.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browser, checkVapid, decrypt, fakePush } from "./push-fake.ts";
import { ADDON_NOTIFY, BRUCE_INSTANCE, useSandbox } from "./helpers.ts";

const dir = mkdtempSync(join(tmpdir(), "bwos-notify-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({
  instance: BRUCE_INSTANCE, // The owner's own OS (his names on every notification)
  host: "127.0.0.1", port: 4999, auth: { token: "" }, terminals: false, workspaces: [],
  mira: { exec: "local", ssh: "", missionControl: "", financeOS: "" },
  library: { root: join(dir, "library"), inboxes: [], projects: [], sources: [] },
  studio: { model: "", maxConcurrent: 1, saveTo: "Inbox/Studio" }, jot: { timezone: "America/Los_Angeles" },
}));
useSandbox({ dir });
process.env.BWOS_PUSH_ANY = "1";
const N = await import("../server/notify.ts"); // after the env above: config.ts reads it on import

let push: Awaited<ReturnType<typeof fakePush>>;
before(async () => { push = await fakePush(); });
after(() => push.close());
const pushes = (n: number, settle?: number) => push.take(n, settle);
const device = (name: string) => browser(push.base, name);

test("encryption matches RFC 8291's example message byte for byte", () => {
  const b = (s: string) => Buffer.from(s, "base64url");
  const out = N.encrypt(b("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
    b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"), b("BTBZMqHH6r4Tts7J_aSIgg"),
    { salt: b("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
  assert.equal(out.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

test("the data files are private (mode 600) and the VAPID key is made once", () => {
  for (const f of ["notify.sqlite", "vapid.json"]) assert.equal(statSync(join(dir, "data", f)).mode & 0o777, 0o600, f);
  assert.equal(Buffer.from(N.overview().publicKey!, "base64url").length, 65);
});

test("dedupe by key inside its window, a new one after it; titles and bodies are one redacted line", () => {
  const t0 = Date.now();
  const a = N.notify({ category: "crons", title: "Nightly  sync\nfailed", body: "token=ghp_" + "a1B2c3D4e5".repeat(4), key: "k1", windowMs: 60_000, push: false }, t0)!;
  assert.equal(a.deduped, false);
  assert.equal(a.title, "Nightly sync failed");
  assert.doesNotMatch(a.body, /ghp_/);
  assert.equal(a.urgency, "normal", "the category's default");
  const b = N.notify({ category: "crons", title: "again", key: "k1", windowMs: 60_000, push: false }, t0 + 30_000)!;
  assert.equal(b.deduped, true);
  assert.equal(b.id, a.id);
  const c = N.notify({ category: "crons", title: "again later", key: "k1", windowMs: 60_000, push: false }, t0 + 61_000)!;
  assert.equal(c.deduped, false);
  assert.notEqual(c.id, a.id);
  // only a path in this app is kept as the link
  assert.equal(N.notify({ category: "system", title: "x", url: "https://evil.example/", push: false })!.url, null);
  assert.equal(N.notify({ category: "system", title: "x", url: "//evil.example/", push: false })!.url, null);
  assert.equal(N.notify({ category: "system", title: "x", url: "/?jot=remind", push: false })!.url, "/?jot=remind");
  assert.throws(() => N.notify({ category: "nope" as any, title: "x" }), /category/);
});

test("the phone bridge receives clean, deduped pushes and leaves Crew replies to the line", async () => {
  const { pushForNotification } = await import("../server/app-line/push.ts");
  const frames: NonNullable<ReturnType<typeof pushForNotification>>[] = [];
  const off = N.onNotify((note, key) => { const frame = pushForNotification(note, key); if (frame) frames.push(frame); });
  try {
    const clock = Date.now();
    const raise = (category: N.Category, key?: string, push?: boolean) => N.notify({
      category, title: "A sample\nnotice", body: "Token: ghp_" + "a1B2c3D4e5".repeat(4), key, push,
    }, clock);
    for (const category of ["approvals", "reminders", "crons", "studio", "family", "system", "crew"] as const) {
      raise(category, "push-test:" + category);
      raise(category, "push-test:" + category, true);
      raise(category, "quiet-test:" + category, false);
    }
    raise("approvals", "approval:OA-ABC123");
    assert.deepEqual(frames.map(({ category, priority }) => [category, priority]), [
      ["needs", "high"], ["reminders", "high"], ["crons", "normal"], ["studio", "normal"], ["family", "normal"], ["system", "normal"], ["needs", "high"],
    ]);
    assert.ok(frames.every((f) => f.title === "A sample notice" && f.body === "Token: [redacted]" && f.quickChoices === undefined));
    assert.deepEqual(frames.at(-1)?.open, { kind: "need", id: "approval:OA-ABC123" });
  } finally { off(); }
  N.notify({ category: "system", title: "Unsubscribed" });
  assert.equal(frames.length, 7);
  N.clear({ all: true });
});

test("the phone bridge carries Messages notices as replies: who and what kind, never a word of it, one line per person", async () => {
  const { pushForNotification } = await import("../server/app-line/push.ts");
  const frames: NonNullable<ReturnType<typeof pushForNotification>>[] = [];
  const off = N.onNotify((note, key) => { const frame = pushForNotification(note, key); if (frame) frames.push(frame); });
  try {
    N.notify({ category: "messages", owner: true, title: "New message from Sam", key: "messages:L1:m1", url: "/?view=messages&person=L1" });
    N.notify({ category: "messages", owner: true, title: "Sam sent a locked note", key: "messages:L1:m2", url: "/?view=messages&person=L1" });
    N.notify({ category: "messages", owner: true, title: "New message from Robin", key: "messages:L2:m3", url: "/?view=messages&person=L2" });
  } finally { off(); }
  assert.equal(frames.length, 3, "each one reaches the phone");
  assert.deepEqual(frames.map((f) => [f.category, f.priority]), [["replies", "normal"], ["replies", "normal"], ["replies", "normal"]]);
  assert.deepEqual(frames.map((f) => f.title), ["New message from Sam", "Sam sent a locked note", "New message from Robin"]);
  assert.ok(frames.every((f) => f.body === "Open Messages to read it."), JSON.stringify(frames.map((f) => f.body)));
  assert.deepEqual(frames.map((f) => f.open), ["L1", "L1", "L2"].map((path) => ({ kind: "area", id: "messages", path })));
  assert.deepEqual(frames.map((f) => f.collapseId), ["messages:L1", "messages:L1", "messages:L2"], "one line per person on the lock screen");
  N.clear({ all: true });
});

test("pruned to 30 days and 500; newest first; read, mark all, clear", () => {
  N.clear({ all: true });
  const now = Date.now();
  N.notify({ category: "system", title: "old", push: false }, now - 31 * 86_400_000);
  for (let i = 0; i < 510; i++) N.notify({ category: "studio", title: `n${i}`, push: false }, now - (510 - i) * 1000);
  const l = N.list({ limit: 200 });
  assert.equal(l.total, 500);
  assert.equal(l.items[0].title, "n509", "newest first");
  assert.ok(!N.list({ limit: 200, before: l.items.at(-1)!.createdAt }).items.some((x) => x.title === "old"), "31 days old is gone");
  assert.equal(l.unread, 500);
  assert.deepEqual(N.markRead({ ids: [l.items[0].id, l.items[1].id, "not-an-id"] }), { unread: 498 });
  assert.ok(N.list({ limit: 2 }).items.every((x) => x.readAt));
  assert.deepEqual(N.markRead({ all: true }), { unread: 0 });
  N.notify({ category: "studio", title: "fresh", push: false });
  assert.equal(N.list().unread, 1);
  const first = N.list({ limit: 1 }).items[0];
  N.clear({ ids: [first.id] });
  assert.equal(N.list().total, 499, "the fresh one pushed the oldest out; clearing it leaves 499");
  assert.deepEqual(N.clear({ all: true }), { unread: 0 });
  assert.equal(N.list().total, 0);
});

test("quiet hours wrap midnight in Bruce's zone; routing by category", () => {
  const la = (hhmm: string) => Date.parse(`2026-09-29T${hhmm}:00-07:00`); // PDT
  const q = { from: "23:00", to: "07:00" };
  assert.equal(N.inQuiet(q, la("23:30")), true);
  assert.equal(N.inQuiet(q, la("06:59")), true);
  assert.equal(N.inQuiet(q, la("07:00")), false);
  assert.equal(N.inQuiet(q, la("12:00")), false);
  assert.equal(N.inQuiet({ from: "13:00", to: "14:00" }, la("13:30")), true);
  assert.equal(N.inQuiet({ from: "09:00", to: "09:00" }, la("09:00")), false, "same start and end: none");
  const p = { cats: { approvals: "on", reminders: "on", crons: "failures", studio: "on", crew: "off", system: "on", school: "on", signups: "on", family: "on" }, quiet: { on: true, ...q } } as N.Prefs;
  assert.equal(N.wants(p, { category: "crew", urgency: "normal" }, la("12:00")), false, "crew is off by default");
  assert.equal(N.wants(p, { category: "crons", urgency: "normal" }, la("12:00")), true, "a failure");
  assert.equal(N.wants(p, { category: "crons", urgency: "low" }, la("12:00")), false, "an every-run opt-in, on a failures-only device");
  assert.equal(N.wants(p, { category: "studio", urgency: "normal" }, la("23:30")), false, "quiet");
  assert.equal(N.wants(p, { category: "reminders", urgency: "high" }, la("23:30")), true, "high comes through quiet hours");
});

test("push: each device gets what it chose, encrypted for it, with TTL / Urgency / VAPID; a device in use gets the banner instead", async () => {
  const A = device("A"), B = device("B");
  const da = N.addDevice({ name: "Chrome on Android", platform: "Android", subscription: A.sub });
  const db = N.addDevice({ name: "Mac", platform: "Mac", subscription: B.sub });
  assert.deepEqual(Object.fromEntries(Object.entries(da.prefs.cats).filter(([k]) => !ADDON_NOTIFY.has(k))), { approvals: "on", reminders: "on", crons: "failures", studio: "on", crew: "off", system: "on", school: "on", family: "on", projects: "pings", messages: "on" }, "defaults (an add-on's own categories are its tests')");
  N.updateDevice(db.id, { prefs: { cats: { crew: "on", crons: "all" }, quiet: { on: true, from: "23:00", to: "07:00" } } });
  assert.equal(N.addDevice({ name: "Chrome on Android (renamed)", subscription: A.sub }).id, da.id, "the same endpoint again is the same device");
  assert.throws(() => N.addDevice({ name: "x", subscription: { ...A.sub, endpoint: "https://evil.example/push" } }), /isn't a push service/);
  assert.throws(() => N.addDevice({ name: "x", subscription: { ...A.sub, keys: { p256dh: "AAAA", auth: A.sub.keys.auth } } }), /malformed/);

  const noon = Date.parse("2026-09-29T12:00:00-07:00"), late = Date.parse("2026-09-29T23:30:00-07:00");
  const who = (g: Got[]) => g.map((x) => x.path).sort();

  N.notify({ category: "crons", urgency: "normal", title: "Backup failed", body: "Otto · exit 1", url: "/?crew=schedules&job=hermes%2Fdefault.x", key: "cron:fail:x" }, noon);
  const fail = await pushes(2);
  assert.deepEqual(who(fail), ["/push/A", "/push/B"]);
  for (const g of fail) {
    const dev = g.path.endsWith("A") ? A : B;
    assert.equal(g.headers.ttl, String(6 * 3600));
    assert.equal(g.headers.urgency, "normal");
    assert.equal(g.headers["content-encoding"], "aes128gcm");
    assert.match(String(g.headers.topic), /^[\w-]{32}$/, "a Topic from the key, so a newer one replaces an undelivered one");
    checkVapid(g.headers, dev.sub.endpoint, N.overview().publicKey!);
    const p = decrypt(g.body, dev.ecdh, dev.auth);
    assert.deepEqual(Object.keys(p).sort(), ["at", "body", "category", "id", "tag", "title", "urgency", "url"], "summaries only");
    assert.equal(p.title, "Backup failed");
    assert.equal(p.url, "/?crew=schedules&job=hermes%2Fdefault.x");
  }
  N.notify({ category: "crons", urgency: "low", title: "Digest ran", key: "cron:run:y" }, noon);
  assert.deepEqual(who(await pushes(1)), ["/push/B"], "every-run opt-ins only reach a device set to Every run");
  N.notify({ category: "crew", title: "Mira replied" }, noon);
  assert.deepEqual(who(await pushes(1)), ["/push/B"], "crew is off unless turned on");
  N.notify({ category: "studio", title: "Motion v1 ready" }, late);
  assert.deepEqual(who(await pushes(1)), ["/push/A"], "B is in quiet hours");
  N.notify({ category: "reminders", urgency: "high", title: "Reminder", body: "Call the bank" }, late);
  const high = await pushes(2);
  assert.deepEqual(who(high), ["/push/A", "/push/B"], "high urgency comes through quiet hours");
  assert.equal(high[0].headers.ttl, String(24 * 3600));
  assert.equal(high[0].headers.urgency, "high");
  N.notify({ category: "system", title: "dedupe me", key: "sys:1" }, noon);
  await pushes(2);
  N.notify({ category: "system", title: "dedupe me", key: "sys:1" }, noon + 1000);
  assert.equal((await pushes(0, 400)).length, 0, "a repeat inside the window isn't pushed again");

  // a focused tab on device A: A gets the banner (the live channel), not a push; the chat it shows is "being looked at"
  const req = new EventEmitter(), writes: string[] = [];
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write: (s: string) => { writes.push(s); return true; } });
  N.stream(req as any, res as any, new URL("http://x/?tab=tabtest01"));
  assert.deepEqual(N.presence({ tab: "tabtest01", focused: true, where: "comms:default:s1", device: da.id }), { ok: true });
  assert.equal(N.lookingAt("comms:default:s1"), true);
  N.notify({ category: "studio", title: "Image ready" }, noon);
  assert.deepEqual(who(await pushes(1)), ["/push/B"]);
  assert.ok(writes.some((w) => w.startsWith("event: note") && w.includes("Image ready")), "the open tab got it live");
  res.emit("close");
  assert.equal(N.lookingAt("comms:default:s1"), false, "gone with its stream");
});

test("a push service's 410 drops the device and says so in the bell; Send test reports it", async () => {
  const C = device("C");
  const dc = N.addDevice({ name: "Old phone", platform: "Android", subscription: C.sub });
  push.state.status["/push/C"] = 410;
  const r = await N.testDevice(dc.id);
  assert.equal(r.ok, false);
  assert.equal(r.gone, true);
  assert.equal(r.device, null);
  push.state.got = [];
  assert.ok(!N.devices().some((x) => x.id === dc.id), "removed");
  const note = N.list().items.find((x) => x.title === "Old phone stopped getting notifications");
  assert.ok(note, "an in-app notice about it");
  // a failure that isn't 404/410 is recorded on the device, which stays
  const D = device("D");
  const dd = N.addDevice({ name: "Flaky", subscription: D.sub });
  push.state.status["/push/D"] = 429;
  const r2 = await N.testDevice(dd.id);
  assert.equal(r2.ok, false);
  assert.equal(r2.gone, false);
  assert.match(r2.device!.lastError!, /^HTTP 429/);
  push.state.status["/push/D"] = 201;
  const r3 = await N.testDevice(dd.id);
  assert.equal(r3.ok, true);
  assert.ok(r3.device!.lastOkAt);
  const t = decrypt(push.state.got.find((g) => g.path === "/push/D")!.body, D.ecdh, D.auth);
  assert.equal(t.title, "Test from Baselyn OS");
  N.removeDevice(dd.id);
});

test("cron preferences: validated, per job, and the stall thresholds", () => {
  const s = N.saveSettings({ crons: { runs: "every", jobs: { "hermes/default.abc": "off", "system/user.x.timer": "every" }, stall: { jobs: 3, minutes: 30 } } });
  assert.deepEqual(s.crons, { runs: "every", jobs: { "hermes/default.abc": "off", "system/user.x.timer": "every" }, stall: { jobs: 3, minutes: 30 } });
  assert.deepEqual(N.saveSettings({ crons: { jobs: { "hermes/default.abc": "default" } } }).crons.jobs, { "system/user.x.timer": "every" });
  assert.throws(() => N.saveSettings({ crons: { runs: "sometimes" } }), /runs must be/);
  assert.throws(() => N.saveSettings({ crons: { jobs: { "../etc": "off" } } }), /unknown job/);
  assert.throws(() => N.saveSettings({ crons: { stall: { minutes: 1 } } }), /minutes is 5–720/);
  N.saveSettings({ crons: { runs: "failures", jobs: { "system/user.x.timer": null } } });
});

test("legacy notices are reworded and only appear to a signed-in owner", () => {
  const legacy = N.notify({ category: "system", title: "Private caller", body: "Private note", key: "sample_legacy:1", push: false })!;
  const other = N.notify({ category: "system", title: "Other notice", key: "sampleXlegacy:1", push: false })!;
  N.markRead({ ids: [legacy.id] });
  N.tightenLegacyByKeyPrefix(["sample_legacy:", ""], { title: " Activity\nupdate ", body: "" });
  const saved = N.list().items.find((note) => note.id === legacy.id);
  assert.equal(saved?.title, "Activity update");
  assert.equal(saved?.body, "");
  assert.ok(saved?.readAt);
  for (const view of [{ owner: false }, { owner: true, signed: false }]) {
    const { items } = N.list(view);
    assert.ok(!items.some((note) => note.id === legacy.id));
    assert.ok(items.some((note) => note.id === other.id));
  }
});
