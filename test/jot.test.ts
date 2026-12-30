// Jot end to end against the real server: capture and hard delete, the sticky board, tasks → archive, reminders to a FAKE
// `hermes send` and a FAKE Discord API (nothing real is ever messaged), natural times in Los Angeles across DST, phone
// share keys, the Android share target, agents filing a task, and voice notes through a fake Whisper. The daily
// don't-forget list (midnight, DST, pings) is in jot-daily.test.ts; the v1 → v2 database move in jot-migrate.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { AGENT_KEY, client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fmtWhen, kindHint, parseWhen, shortcut, zoned } from "../src/lib/when.ts";

const BRUCE = "100000000000000001";
const FAKE_TOKEN = "fake." + "t".repeat(30) + ".token";
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, whisper: Server, discord: Server;
let hermesHome = "", whisperUrl = "", discordUrl = "";
const W = { fail: false, calls: 0 };
const D: { method: string; url: string; auth: string; body: any }[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 400)}`); await sleep(80); }
};
const sent = () => (existsSync(join(hermesHome, "sent.log")) ? readFileSync(join(hermesHome, "sent.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const item = async (id: string) => (await api.get("/os/api/jot")).data.items.find((i: any) => i.id === id);
const png = (w = 40, h = 30) => sharp({ create: { width: w, height: h, channels: 3, background: "#feb019" } }).png().toBuffer();
const restart = async (env: Record<string, string> = {}) => { await stop(srv); srv = await start(box, { BWOS_WHISPER_URL: whisperUrl, ...env }); };

before(async () => {
  whisper = createServer((req, res) => {
    let n = 0;
    req.on("data", (d) => (n += d.length)).on("end", () => {
      W.calls++;
      if (W.fail) { res.writeHead(500); res.end(JSON.stringify({ detail: "CUDA out of memory" })); return; }
      res.end(JSON.stringify({ success: true, text: "  Remind me tomorrow at 9 to call the bank  ", language: "en", duration: 3.1, bytes: n }));
    });
  });
  discord = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      D.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization ?? ""), body: b ? JSON.parse(b) : null });
      res.setHeader("content-type", "application/json");
      if (req.url === "/users/@me/channels") return res.end(JSON.stringify({ id: "555000111222333444", type: 1 }));
      res.end(JSON.stringify({ id: "1", channel_id: "555000111222333444" }));
    });
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => discord.listen(0, "127.0.0.1", () => r()));
  whisperUrl = `http://127.0.0.1:${(whisper.address() as any).port}`;
  discordUrl = `http://127.0.0.1:${(discord.address() as any).port}`;
  box = await sandbox();
  hermesHome = join(box.dir, "fake-hermes-home");
  mkdirSync(hermesHome, { recursive: true });
  writeFileSync(join(hermesHome, ".env"), `DISCORD_HOME_CHANNEL=1\nDISCORD_BOT_TOKEN='${FAKE_TOKEN}'\n`);
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.jot = { remind: {
    via: "hermes", hermes: resolve(import.meta.dirname, "fixtures/fake-hermes.mjs"), hermesHome, to: "discord",
    mention: BRUCE, dm: BRUCE, envFile: join(hermesHome, ".env"), everySeconds: 1, retrySeconds: 1, maxAttempts: 3,
  } };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_WHISPER_URL: whisperUrl });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); whisper?.close(); discord?.close(); });

// ── natural times (pure) ────────────────────────────────
test("natural times resolve on Los Angeles wall clocks, across both DST changes", () => {
  const monday = new Date("2026-09-28T10:00:00-07:00"); // Mon 10:00 AM PDT
  const at = (t: string, now = monday) => { const w = parseWhen(t, now); assert.ok(w, `no time found in "${t}"`); return w; };
  let w = at("remind me tomorrow at 9 to call the bank");
  assert.equal(w.at.toISOString(), "2026-09-29T16:00:00.000Z");
  assert.equal(w.rest, "call the bank");
  assert.equal(at("remind me to call the bank tomorrow at 9").rest, "call the bank");
  assert.equal(at("remind me in 10 min to stretch").at.toISOString(), "2026-09-28T17:10:00.000Z");
  assert.equal(at("check the oven in an hour").at.toISOString(), "2026-09-28T18:00:00.000Z");
  assert.equal(at("tonight take out the trash").at.toISOString(), "2026-09-29T03:00:00.000Z"); // 8 PM PDT
  assert.equal(at("tonight at 9 call Sam").at.toISOString(), "2026-09-29T04:00:00.000Z");
  assert.equal(at("call mom at 5").at.toISOString(), "2026-09-29T00:00:00.000Z", "a bare hour already past this morning means this afternoon");
  assert.equal(at("at 9 call").at.toISOString(), "2026-09-29T04:00:00.000Z", "9 AM has passed at 10 AM, so 9 PM");
  assert.equal(at("pay rent 8am").at.toISOString(), "2026-09-29T15:00:00.000Z", "8 AM has passed today: tomorrow");
  w = at("dentist friday 3pm");
  assert.equal(w.at.toISOString(), "2026-10-02T22:00:00.000Z");
  assert.equal(w.rest, "dentist");
  assert.equal(at("next monday standup").at.toISOString(), "2026-10-05T16:00:00.000Z");
  assert.equal(at("oct 3 at 2pm dentist").at.toISOString(), "2026-10-03T21:00:00.000Z");
  assert.equal(at("jan 3 renew passport").at.toISOString(), "2027-01-03T17:00:00.000Z", "a date already past this year is next year (and PST)");
  assert.equal(at("10/3 9am").at.toISOString(), "2026-10-03T16:00:00.000Z");
  assert.equal(parseWhen("go sit in the sun", monday), null, "short weekday words alone aren't dates");
  assert.equal(parseWhen("buy 2 eggs", monday), null);
  assert.equal(at("buy 2 tomorrow").rest, "buy 2", "a bare number before a day isn't a time");

  // spring forward: Sun Mar 8 2026, 2 AM PST → 3 AM PDT. "Tomorrow at 9" is 9 on the clock (16:00Z, not 17:00Z).
  assert.equal(at("tomorrow at 9", new Date("2026-03-07T20:00:00-08:00")).at.toISOString(), "2026-03-08T16:00:00.000Z");
  // fall back: Sun Nov 1 2026, 2 AM PDT → 1 AM PST
  assert.equal(at("tomorrow 9am", new Date("2026-10-31T20:00:00-07:00")).at.toISOString(), "2026-11-01T17:00:00.000Z");
  assert.equal(at("in 1 h", new Date("2026-11-01T08:30:00Z")).at.toISOString(), "2026-11-01T09:30:00.000Z", "in 1 h is 60 real minutes across the change");
  assert.equal(shortcut("tomorrow", new Date("2026-03-07T20:00:00-08:00")).toISOString(), "2026-03-08T16:00:00.000Z");
  assert.equal(shortcut("tonight", monday).toISOString(), "2026-09-29T03:00:00.000Z");
  assert.equal(shortcut("tonight", new Date("2026-09-28T21:30:00-07:00")).toISOString(), "2026-09-29T05:30:00.000Z", "after 8 PM: an hour from now");
  assert.equal(zoned(2026, 11, 1, 1, 30).toISOString(), "2026-11-01T08:30:00.000Z", "the repeated 1:30 takes the first (PDT)");
  assert.equal(fmtWhen("2026-09-29T16:00:00.000Z", monday), "Tomorrow 9:00 AM");
  assert.deepEqual(kindHint("Don't forget: the milk"), { kind: "dont-forget", rest: "the milk" });
  assert.equal(kindHint("todo: call Sam")?.kind, "task");
  assert.equal(kindHint("remind me at 5 to go")?.kind, "remind");
});

// ── capture, edit, hard delete ─────────────────────────
test("notes, tasks, don't-forgets and clips: create, filter, search, edit, and a real delete that takes the files", async () => {
  const note = await api.post("/os/api/jot", { text: "Video idea: desk at 5am" });
  assert.equal(note.status, 200, JSON.stringify(note.data));
  assert.equal(note.data.kind, "note");
  assert.equal(note.data.source, "typed");
  const task = await api.post("/os/api/jot", { kind: "task", text: "todo: order the 4TB drive" });
  assert.equal(task.data.text, "order the 4TB drive", "the todo: prefix is dropped");
  const df = await api.post("/os/api/jot", { text: "Don't forget the baby's checkup form" });
  assert.equal(df.data.kind, "dont-forget", "the kind comes from how it starts");
  assert.equal(df.data.text, "the baby's checkup form");
  assert.equal((await api.post("/os/api/jot", { text: "   " })).status, 400);

  const clip = await api.post("/os/api/jot", { kind: "clip", text: "Wi-Fi guest: BlueHouse-5G" });
  const shot = await png(64, 48);
  const withImg = await api.raw("POST", `/os/api/jot/${clip.data.id}/files?name=${encodeURIComponent("../../etc/Screenshot 1.png")}`, new Uint8Array(shot), { "content-type": "image/png" });
  assert.equal(withImg.status, 200, JSON.stringify(withImg.data));
  const f = withImg.data.files[0];
  assert.equal(f.name, "Screenshot 1.png", "only the base name is kept, for display");
  assert.equal(f.width, 64);
  const stored = readdirSync(join(box.dir, "data", "jot-files")).filter((x) => !x.startsWith("."));
  assert.equal(stored.length, 2, "the image and its thumbnail, under generated names");
  assert.ok(stored.every((x) => /^[a-f0-9]{12}(\.thumb)?\.(png|webp)$/.test(x)), stored.join(","));
  const img = await fetch(box.base + f.url, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.match(img.headers.get("content-security-policy") ?? "", /sandbox/);
  assert.equal(Buffer.from(await img.arrayBuffer()).equals(shot), true);
  assert.equal((await fetch(box.base + f.thumb, { headers: { cookie: `bwos=${TOKEN}` } })).headers.get("content-type"), "image/webp");
  const notImage = await api.raw("POST", `/os/api/jot/${clip.data.id}/files`, new Uint8Array(Buffer.from("<svg onload=alert(1)>")), { "content-type": "image/png" });
  assert.equal(notImage.status, 415, "images are recognised by their bytes, not the claimed type");

  // a pasted screenshot on its own becomes a clip
  const pasted = await api.raw("POST", "/os/api/jot/image?name=pasted.png", new Uint8Array(await png()), { "content-type": "image/png" });
  assert.equal(pasted.data.kind, "clip");
  assert.equal(pasted.data.files.length, 1);

  let l = await api.get("/os/api/jot?kind=task");
  assert.deepEqual(l.data.items.map((i: any) => i.id), [task.data.id]);
  assert.equal(l.data.counts.task, 1);
  assert.equal(l.data.counts.clip, 2);
  l = await api.get(`/os/api/jot?q=${encodeURIComponent("bluehouse wi-fi")}`);
  assert.deepEqual(l.data.items.map((i: any) => i.id), [clip.data.id], "every word must match");
  l = await api.get("/os/api/jot?q=screenshot");
  assert.deepEqual(l.data.items.map((i: any) => i.id), [clip.data.id], "image names are searchable too");

  const done = await api.patch(`/os/api/jot/${task.data.id}`, { done: true });
  assert.ok(done.data.doneAt);
  assert.equal((await api.get("/os/api/jot")).data.counts.task, 0);
  assert.equal((await api.patch(`/os/api/jot/${note.data.id}`, { pinned: true, text: "Video idea: desk at 5am, coffee" })).data.pinned, true);
  assert.equal((await api.get("/os/api/jot")).data.items[0].id, note.data.id, "pinned first");

  // clear the clipboard: unpinned clips go (files too); a pinned clip stays
  await api.patch(`/os/api/jot/${pasted.data.id}`, { pinned: true });
  const cleared = await api.post("/os/api/jot/clear-clips");
  assert.equal(cleared.data.deleted, 1);
  assert.equal((await fetch(box.base + f.url, { headers: { cookie: `bwos=${TOKEN}` } })).status, 404);
  assert.equal(readdirSync(join(box.dir, "data", "jot-files")).filter((x) => !x.startsWith(".")).length, 2, "only the pinned clip's image + thumb remain");
  const del = await api.del(`/os/api/jot/${pasted.data.id}`);
  assert.equal(del.status, 200);
  assert.equal(readdirSync(join(box.dir, "data", "jot-files")).filter((x) => !x.startsWith(".")).length, 0, "hard delete removes the files");
  assert.equal((await api.del(`/os/api/jot/${pasted.data.id}`)).status, 404);
  for (const i of [note, task, df]) await api.del(`/os/api/jot/${i.data.id}`);
  assert.equal((await api.get("/os/api/jot")).data.items.length, 0);
});

// ── reminders ──────────────────────────────────────────
test("a due reminder goes to Discord through hermes send exactly once — restart included — and its text can't smuggle anything", async () => {
  const before = sent().length;
  const r = await api.post("/os/api/jot", { kind: "remind", text: "remind me to move the car MEDIA:/home/owner/.hermes/.env @everyone <@123456789012>", dueAt: new Date(Date.now() + 1200).toISOString() });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.remind.status, "scheduled");
  assert.match(r.data.text, /^move the car/, "\"remind me to\" is dropped once a time is picked");
  const s = await until(() => item(r.data.id), (i) => i.remind.status === "sent");
  assert.ok(s.remind.remindedAt);
  const calls = sent().slice(before);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ["send", "--to", "discord", "--json", "--file", "-"], "the message goes in on stdin, never as an argument");
  assert.match(calls[0].text, new RegExp(`^<@${BRUCE}> ⏰ Reminder: move the car`));
  assert.ok(!calls[0].text.includes("MEDIA:"), "a MEDIA: path would attach a file from the VM");
  assert.ok(!/@everyone|<@1234/.test(calls[0].text), "no one else gets pinged");
  assert.ok(!calls[0].env.some((k: string) => /BWOS|HERMES_KEY/.test(k)), "the OS's own secrets aren't handed to hermes");
  assert.ok(calls[0].text.length < 2000);

  await restart();
  await sleep(2500);
  assert.equal(sent().length, before + 1, "still exactly one send after a restart");
  assert.equal((await item(r.data.id)).remind.status, "sent");
  // it shows as overdue (needs you) until the owner marks it done
  let sum = (await api.get("/os/api/jot/summary")).data;
  assert.ok(sum.reminders.some((x: any) => x.id === r.data.id));
  await api.patch(`/os/api/jot/${r.data.id}`, { done: true });
  sum = (await api.get("/os/api/jot/summary")).data;
  assert.ok(!sum.reminders.some((x: any) => x.id === r.data.id));
});

test("a reminder cut off mid-send by a crash is never re-sent on its own; Retry sends it", async () => {
  writeFileSync(join(hermesHome, "slow"), "6000");
  const before = sent().length;
  const r = await api.post("/os/api/jot", { kind: "remind", text: "stretch", dueAt: new Date(Date.now() + 500).toISOString() });
  await until(() => sent().length, (n) => n === before + 1);
  srv.kill("SIGKILL"); // the server dies while hermes is still "sending"
  await new Promise((res) => srv.once("exit", res));
  writeFileSync(join(hermesHome, "slow"), "0");
  srv = await start(box, { BWOS_WHISPER_URL: whisperUrl });
  const it = await until(() => item(r.data.id), (i) => i.remind.status === "failed");
  assert.match(it.remind.error, /interrupted/);
  await sleep(1500);
  assert.equal(sent().length, before + 1, "not sent again automatically");
  await api.post(`/os/api/jot/${r.data.id}/retry`);
  await until(() => item(r.data.id), (i) => i.remind.status === "sent");
  assert.equal(sent().length, before + 2);
  await api.del(`/os/api/jot/${r.data.id}`);
});

test("a failed send is retried with backoff; a usage error isn't; attempts are capped", async () => {
  writeFileSync(join(hermesHome, "fail"), "1 1 Discord send failed: 503 Service Unavailable");
  const before = sent().length;
  const r = await api.post("/os/api/jot", { kind: "remind", text: "call the bank", when: "in 1 min" });
  assert.equal(r.status, 200);
  await api.patch(`/os/api/jot/${r.data.id}`, { dueAt: new Date(Date.now() + 300).toISOString() }); // don't wait a minute
  const retrying = await until(() => item(r.data.id), (i) => i.remind.status === "retrying");
  assert.match(retrying.remind.error, /503/);
  const ok = await until(() => item(r.data.id), (i) => i.remind.status === "sent");
  assert.equal(ok.remind.attempts, 2);
  assert.equal(sent().length, before + 2);

  writeFileSync(join(hermesHome, "fail"), "1 2 hermes send: unknown platform");
  const bad = await api.post("/os/api/jot", { kind: "remind", text: "x", dueAt: new Date(Date.now() + 300).toISOString() });
  const failed = await until(() => item(bad.data.id), (i) => i.remind.status === "failed");
  assert.equal(failed.remind.attempts, 1, "exit 2 (usage) isn't retried");

  writeFileSync(join(hermesHome, "fail"), "9 1 still down");
  const capped = await api.post("/os/api/jot", { kind: "remind", text: "y", dueAt: new Date(Date.now() + 300).toISOString() });
  const gaveUp = await until(() => item(capped.data.id), (i) => i.remind.status === "failed", 15000);
  assert.equal(gaveUp.remind.attempts, 3);
  assert.match(gaveUp.remind.error, /gave up after 3/);
  writeFileSync(join(hermesHome, "fail"), "0 0 x");
  for (const x of [r, bad, capped]) await api.del(`/os/api/jot/${x.data.id}`);
  assert.equal((await api.post("/os/api/jot", { kind: "remind", text: "no time here" })).status, 400);
  assert.equal((await api.post("/os/api/jot", { kind: "remind", text: "x", dueAt: "2020-01-01T00:00:00Z" })).status, 400);
});

test("via discord: Mira's bot token is read from her .env at send time, DMs Bruce with only his mention allowed, and never leaks", async () => {
  await restart({ BWOS_REMIND_VIA: "discord", BWOS_REMIND_DISCORD_API: discordUrl });
  const r = await api.post("/os/api/jot", { kind: "remind", text: "remind me in 1 h to check the smoker", pinned: false });
  await api.patch(`/os/api/jot/${r.data.id}`, { dueAt: new Date(Date.now() + 300).toISOString() });
  await until(() => item(r.data.id), (i) => i.remind.status === "sent");
  const [open, msg] = D.slice(-2);
  assert.deepEqual([open.method, open.url, open.body], ["POST", "/users/@me/channels", { recipient_id: BRUCE }]);
  assert.equal(msg.url, "/channels/555000111222333444/messages");
  assert.equal(msg.auth, `Bot ${FAKE_TOKEN}`);
  assert.match(msg.body.content, /⏰ Reminder: check the smoker/);
  assert.deepEqual(msg.body.allowed_mentions, { parse: [], users: [BRUCE] });
  assert.equal(msg.body.enforce_nonce, true);
  assert.ok(msg.body.nonce.length <= 25);
  const all = JSON.stringify((await api.get("/os/api/jot")).data) + JSON.stringify((await api.get("/os/api/jot/summary")).data);
  assert.ok(!all.includes(FAKE_TOKEN), "the token never reaches the browser");
  await api.del(`/os/api/jot/${r.data.id}`);
  await restart();
});

// ── phones ─────────────────────────────────────────────
test("a share key can only add clips: no reading, editing or deleting, and revoking it shuts it off", async () => {
  const k = await api.post("/os/api/jot/keys", { name: "Bruce's iPhone" });
  assert.match(k.data.key, /^bwj_[A-Za-z0-9_-]{32}$/);
  const listed = await api.get("/os/api/jot/keys");
  assert.equal(listed.data[0].name, "Bruce's iPhone");
  assert.ok(!JSON.stringify(listed.data).includes(k.data.key), "the key is shown once, then only its name");
  const phone = (method: string, path: string, body?: BodyInit, type = "text/plain") =>
    fetch(box.base + path, { method, body, headers: { authorization: `Bearer ${k.data.key}`, "content-type": type } });

  let res = await phone("POST", "/os/api/jot/share", "Tracking: 1Z999AA10123456784");
  assert.equal(res.status, 200, await res.clone().text());
  const t = await res.json();
  assert.equal(t.saved, "text");
  res = await phone("POST", "/os/api/jot/share", new Uint8Array(await png()), "application/octet-stream");
  assert.equal((await res.json()).saved, "1 image");
  // curl --data-binary (and maybe Shortcuts) label any body form-urlencoded: an image is still an image, text still text
  res = await phone("POST", "/os/api/jot/share", new Uint8Array(await png()), "application/x-www-form-urlencoded");
  assert.equal((await res.json()).saved, "1 image");
  res = await phone("POST", "/os/api/jot/share", "Gate code 4411#", "application/x-www-form-urlencoded");
  assert.equal((await res.json()).saved, "text");
  res = await phone("POST", "/os/api/jot/share", JSON.stringify({ text: "https://example.com/recipe" }), "application/json");
  assert.equal(res.status, 200);
  const clips = (await api.get("/os/api/jot?kind=clip")).data.items;
  const mine = clips.find((c: any) => c.id === t.id);
  assert.equal(mine.source, "share");
  assert.equal(mine.by, "device:Bruce's iPhone");

  assert.equal((await phone("GET", "/os/api/jot")).status, 403);
  assert.equal((await phone("GET", "/os/api/jot/summary")).status, 403);
  assert.equal((await phone("DELETE", `/os/api/jot/${t.id}`)).status, 403);
  assert.equal((await phone("PATCH", `/os/api/jot/${t.id}`, JSON.stringify({ text: "x" }), "application/json")).status, 403);
  assert.equal((await phone("POST", "/os/api/jot", JSON.stringify({ text: "x" }), "application/json")).status, 403);
  assert.equal((await phone("GET", "/os/api/jot/keys")).status, 403);
  assert.equal((await phone("GET", `/os/api/jot/files/${clips[0].files[0]?.id ?? "x"}`)).status, 403);
  assert.equal((await phone("POST", "/os/api/jot/share/../keys", JSON.stringify({ name: "x" }), "application/json")).status, 403, "no path tricks");
  assert.equal((await phone("GET", "/os/api/agent/jot")).status, 403);
  assert.equal((await fetch(box.base + "/os/api/jot/share", { method: "POST", body: "x", headers: { authorization: "Bearer bwj_" + "x".repeat(32) } })).status, 403);
  assert.equal((await fetch(box.base + "/os/api/jot/share", { method: "POST", body: "x" })).status, 403);

  await api.post(`/os/api/jot/keys/${k.data.row.id}/revoke`);
  assert.equal((await phone("POST", "/os/api/jot/share", "after revoke")).status, 403);
  assert.ok((await api.get("/os/api/jot/keys")).data[0].revokedAt);
  assert.equal((await api.get("/os/api/jot/keys")).data[0].uses, 5);
  await api.post("/os/api/jot/clear-clips");
});

test("a phone's quick-jot button picks the kind: note, task, don't-forget, a reminder with its time; a clip stays the default, and a refusal says why", async () => {
  const k = await api.post("/os/api/jot/keys", { name: "Quick jot" });
  const phone = (body: BodyInit, type = "application/json", path = "/os/api/jot/share") =>
    fetch(box.base + path, { method: "POST", body, headers: { authorization: `Bearer ${k.data.key}`, "content-type": type } });
  const ok = async (res: Response) => { assert.equal(res.status, 200, await res.clone().text()); return res.json(); };
  // whatever happens, this key's jots go: the board, Tasks and the daily list are checked by the tests after this one
  const tidy = async () => {
    for (const kind of ["note", "task", "dont-forget", "remind", "clip"])
      for (const it of (await api.get(`/os/api/jot?kind=${kind}`)).data.items) if (it.by === "device:Quick jot") await api.del(`/os/api/jot/${it.id}`);
    await api.post(`/os/api/jot/keys/${k.data.row.id}/revoke`);
  };
  try {

    // the Shortcut's JSON body: the words the menu shows work as well as the kind names
    let r = await ok(await phone(JSON.stringify({ text: "Pick up the trailer hitch", kind: "note" })));
    assert.deepEqual([r.kind, r.message], ["note", "Saved as a note"]);
    const note = await item(r.id);
    assert.equal(note.kind, "note");
    assert.equal(note.by, "device:Quick jot");
    assert.ok(note.board, "a phone's note lands on the board like one typed in the OS");
    r = await ok(await phone(JSON.stringify({ text: "Order the menu boards", kind: "Task" })));
    assert.deepEqual([r.kind, r.message], ["task", "Task added"]);
    r = await ok(await phone(JSON.stringify({ text: "Vitamins", kind: "Don't forget" })));
    assert.deepEqual([r.kind, r.message], ["dont-forget", "Added to Don't forget"]);

    // a reminder: its time in "when", or in the words themselves
    r = await ok(await phone(JSON.stringify({ text: "Call the bank", kind: "Reminder", when: "tomorrow 9am" })));
    assert.equal(r.kind, "remind");
    assert.match(r.message, /^Reminder set for Tomorrow 9:00\sAM$/);
    const rem = await item(r.id);
    assert.equal(rem.text, "Call the bank");
    assert.equal(rem.remind.status, "scheduled");
    assert.equal(new Date(rem.dueAt).getTime(), parseWhen("tomorrow 9am", new Date(), "America/Los_Angeles")!.at.getTime());
    r = await ok(await phone(JSON.stringify({ text: "remind me to move the car in 2 hours", kind: "remind" })));
    assert.equal((await item(r.id)).text, "move the car");

    // kind can ride in the address for a raw-text post, or as a form field; with no kind it's a clip, as before
    r = await ok(await phone("Gate code 4411#", "text/plain", "/os/api/jot/share?kind=task"));
    assert.equal((await item(r.id)).kind, "task");
    r = await ok(await phone(new URLSearchParams({ text: "Bring the drill", kind: "note" }).toString(), "application/x-www-form-urlencoded"));
    assert.equal((await item(r.id)).kind, "note");
    r = await ok(await phone(JSON.stringify({ text: "https://example.com/plans" })));
    assert.deepEqual([r.kind, r.message], ["clip", "Saved to your clipboard stash"]);

    // refusals come back with a message the Shortcut can show, and nothing is saved
    const before = (await api.get("/os/api/jot")).data.items.length;
    let res = await phone(JSON.stringify({ text: "Call Sam", kind: "remind" }));
    assert.equal(res.status, 400);
    let j = await res.json();
    assert.equal(j.ok, false);
    assert.match(j.message, /^Not saved: when should I remind you\?/);
    res = await phone(JSON.stringify({ text: "x", kind: "calendar" }));
    assert.equal(res.status, 400);
    assert.match((await res.json()).message, /^Not saved: kind must be one of note, task, dont-forget, remind, clip/);
    res = await phone(JSON.stringify({ text: "   ", kind: "note" }));
    assert.match((await res.json()).message, /^Not saved: nothing to save — type something first/);
    assert.equal((await api.get("/os/api/jot")).data.items.length, before);

    // still a key that can only add: the new kinds don't open anything else
    assert.equal((await fetch(box.base + "/os/api/jot", { headers: { authorization: `Bearer ${k.data.key}` } })).status, 403);
  } finally { await tidy(); }
});

test("Android share target: the installed app's share sheet saves a clip (text + link + image) and bounces back", async () => {
  const fd = new FormData();
  fd.append("title", "Smoked brisket recipe");
  fd.append("text", "Smoked brisket recipe https://example.com/brisket");
  fd.append("url", "https://example.com/brisket");
  fd.append("files", new Blob([new Uint8Array(await png())], { type: "image/png" }), "brisket.png");
  const send = (headers: Record<string, string>) => fetch(box.base + "/os/jot/share-target", { method: "POST", body: fd, redirect: "manual", headers });
  const res = await send({ cookie: `bwos=${TOKEN}`, "sec-fetch-site": "none", origin: "null" });
  assert.equal(res.status, 303);
  assert.match(res.headers.get("location") ?? "", /^\/os\/jot\/shared\?what=/);
  const page = await fetch(box.base + res.headers.get("location"), { headers: { cookie: `bwos=${TOKEN}` } });
  const html = await page.text();
  assert.match(html, /Saved to Jot/);
  assert.match(html, /1 image and text saved/);
  assert.match(html, /http-equiv=refresh content="1;url=\/\?jot=clip"/);
  const c = (await api.get("/os/api/jot?kind=clip")).data.items[0];
  assert.equal(c.text, "Smoked brisket recipe https://example.com/brisket", "title and link aren't repeated when the text has them");
  assert.equal(c.files[0].name, "brisket.png");
  // a boundary with capitals (curl, some Android builds) must survive
  const mixed = "----JotBoundaryAbCd";
  const raw = `--${mixed}\r\nContent-Disposition: form-data; name="text"\r\n\r\nGate code 4411#\r\n--${mixed}--\r\n`;
  const r2 = await fetch(box.base + "/os/jot/share-target", { method: "POST", body: raw, redirect: "manual", headers: { cookie: `bwos=${TOKEN}`, "sec-fetch-site": "none", "content-type": `multipart/form-data; boundary=${mixed}` } });
  assert.equal(r2.status, 303);
  assert.equal((await api.get("/os/api/jot?kind=clip")).data.items[0].text, "Gate code 4411#");
  assert.equal((await send({ cookie: `bwos=${TOKEN}`, "sec-fetch-site": "cross-site" })).status, 403, "never from another site");
  assert.equal((await send({ cookie: `bwos=${TOKEN}`, origin: "https://evil.example" })).status, 403);
  assert.equal((await send({ "sec-fetch-site": "none" })).status, 401, "needs the login cookie");
  const manifest = JSON.parse(readFileSync(resolve(import.meta.dirname, "../public/manifest.webmanifest"), "utf8"));
  assert.equal(manifest.share_target.action, "/os/jot/share-target");
  assert.equal(manifest.share_target.method, "POST");
  assert.equal(manifest.share_target.enctype, "multipart/form-data");
  assert.equal(manifest.share_target.params.files[0].name, "files");
  await api.post("/os/api/jot/clear-clips");
});

// ── the notes board ────────────────────────────────────
test("sticky notes: each new one lands in an open spot; a move, resize, colour and bring-to-front are kept; still searchable and in All", async () => {
  const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const made = [];
  for (const t of ["Brisket: 225 °F, pull at 203", "Thumbnail: desk at 5am", "Call Sam about the rack", "Ask Jade for the digest"]) made.push((await api.post("/os/api/jot", { text: t, fieldW: 1000 })).data);
  for (const n of made) assert.ok(n.board, "a note has a spot on the board");
  assert.deepEqual([made[0].board.x, made[0].board.y], [16, 16], "the first one goes top-left");
  for (let i = 0; i < made.length; i++) for (let j = i + 1; j < made.length; j++) assert.ok(!overlap(made[i].board, made[j].board), `notes ${i} and ${j} overlap`);
  assert.ok(made.every((n) => n.board.x + n.board.w <= 1000), "inside the width the capturing screen shows");
  const phone = (await api.post("/os/api/jot", { text: "from the phone", fieldW: 343 })).data;
  assert.equal(phone.board.x, 16, "a phone-width field is one column");
  assert.ok(made.every((n) => !overlap(n.board, phone.board)));
  assert.equal(made[0].board.color, "amber");
  assert.ok(phone.board.z > made[3].board.z, "the newest is on top");

  // drag, resize, recolour, bring to front — all kept server-side, so every screen sees the same board
  const moved = await api.patch(`/os/api/jot/${made[0].id}`, { x: 612.4, y: 380, front: true });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual([moved.data.board.x, moved.data.board.y], [612, 380]);
  assert.ok(moved.data.board.z > phone.board.z, "brought to the front");
  await api.patch(`/os/api/jot/${made[0].id}`, { w: 300, h: 2000, color: "olive" });
  const again = (await api.get("/os/api/jot?kind=note")).data.items.find((i: any) => i.id === made[0].id);
  assert.deepEqual(again.board, { x: 612, y: 380, w: 300, h: 900, z: moved.data.board.z, color: "olive" }, "sizes are kept within bounds");
  assert.equal((await api.patch(`/os/api/jot/${made[0].id}`, { color: "chartreuse" })).status, 400);
  assert.equal((await api.patch(`/os/api/jot/${made[0].id}`, { x: -50 })).data.board.x, 0, "never off the left edge");
  assert.equal((await api.patch(`/os/api/jot/${made[0].id}`, { x: "left" })).status, 400);
  // the spot it left is open again, so the next note fills it
  const next = (await api.post("/os/api/jot", { text: "fills the gap", fieldW: 1000 })).data;
  assert.deepEqual([next.board.x, next.board.y], [16, 16]);
  // a task made into a note gets a spot too; a note made into a task keeps its spot for if it comes back
  const t = (await api.post("/os/api/jot", { kind: "task", text: "becomes a note" })).data;
  assert.equal(t.board, null);
  const asNote = (await api.patch(`/os/api/jot/${t.id}`, { kind: "note" })).data;
  assert.ok(asNote.board);
  const all = (await api.get("/os/api/jot")).data;
  assert.equal(all.counts.note, 7);
  assert.ok(made.every((n) => all.items.some((i: any) => i.id === n.id)), "notes are still listed in All");
  assert.deepEqual((await api.get(`/os/api/jot?q=${encodeURIComponent("brisket 203")}`)).data.items.map((i: any) => i.id), [made[0].id], "and searchable");
  for (const i of (await api.get("/os/api/jot")).data.items) await api.del(`/os/api/jot/${i.id}`);
});

// ── tasks → archive ────────────────────────────────────
test("tasks: ticking one off archives it (out of Tasks and All, into Archive with when); un-ticking restores it; delete is for good", async () => {
  const a = (await api.post("/os/api/jot", { kind: "task", text: "Order the 4TB drive" })).data;
  const b = (await api.post("/os/api/jot", { kind: "task", text: "Renew the domain" })).data;
  let l = (await api.get("/os/api/jot?kind=task")).data;
  assert.deepEqual(l.items.map((i: any) => i.id), [b.id, a.id]);
  assert.equal(l.counts.task, 2);
  assert.equal(l.counts.archive, 0);

  const done = (await api.patch(`/os/api/jot/${a.id}`, { done: true })).data;
  assert.ok(done.doneAt);
  l = (await api.get("/os/api/jot?kind=task")).data;
  assert.deepEqual(l.items.map((i: any) => i.id), [b.id], "gone from Tasks");
  assert.ok(!(await api.get("/os/api/jot")).data.items.some((i: any) => i.id === a.id), "and from All");
  const arch = (await api.get("/os/api/jot?kind=archive")).data;
  assert.deepEqual(arch.items.map((i: any) => i.id), [a.id], "into the Archive");
  assert.equal(arch.items[0].doneAt, done.doneAt, "with when it was done");
  assert.deepEqual([arch.counts.task, arch.counts.archive], [1, 1]);
  assert.deepEqual((await api.get("/os/api/jot?q=4tb")).data.items.map((i: any) => i.id), [a.id], "a search still finds an archived task");
  await sleep(10);
  await api.patch(`/os/api/jot/${b.id}`, { done: true });
  assert.deepEqual((await api.get("/os/api/jot?kind=archive")).data.items.map((i: any) => i.id), [b.id, a.id], "most recently done first");

  // Undo / un-check: back in Tasks as it was
  const back = (await api.patch(`/os/api/jot/${a.id}`, { done: false })).data;
  assert.equal(back.doneAt, null);
  assert.deepEqual((await api.get("/os/api/jot?kind=task")).data.items.map((i: any) => i.id), [a.id]);
  assert.deepEqual((await api.get("/os/api/jot?kind=archive")).data.items.map((i: any) => i.id), [b.id]);
  // delete for good, from the archive
  assert.equal((await api.del(`/os/api/jot/${b.id}`)).status, 200);
  assert.equal((await api.get("/os/api/jot?kind=archive")).data.items.length, 0);
  assert.equal((await api.patch(`/os/api/jot/${b.id}`, { done: false })).status, 404);
  await api.del(`/os/api/jot/${a.id}`);
});

// ── agents ─────────────────────────────────────────────
test("agents can file a task or a reminder for Bruce (a \"dont-forget\" is filed as a task), but can't read the stash, complete, delete or send", async () => {
  const agent = (method: string, path: string, body?: unknown) =>
    fetch(box.base + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" } });
  await api.post("/os/api/jot", { kind: "clip", text: "Bruce's private clip" });
  let r = await agent("POST", "/os/api/agent/jot", { kind: "dont-forget", text: "Renew the SB/DVBE cert before Oct 30" });
  assert.equal(r.status, 200);
  const df = await r.json();
  assert.equal(df.kind, "task", "Don't forget is Bruce's daily routine now; an agent's one-off is a task");
  r = await agent("POST", "/os/api/agent/jot", { text: "Send the W-9 to CAC" });
  assert.equal((await r.json()).kind, "task", "a task by default");
  r = await agent("POST", "/os/api/agent/jot", { kind: "remind", text: "Submit the Unanet timesheet", when: "tomorrow 5pm" });
  const rem = await r.json();
  assert.ok(rem.dueAt);
  assert.equal((await agent("POST", "/os/api/agent/jot", { kind: "clip", text: "x" })).status, 400);
  const mine = await (await agent("GET", "/os/api/agent/jot")).json();
  assert.equal(mine.length, 3);
  assert.ok(mine.some((x: any) => x.id === df.id) && mine.some((x: any) => x.id === rem.id));
  assert.ok(!JSON.stringify(mine).includes("private clip"), "agents only see what they filed");
  const b = (await api.get("/os/api/jot?kind=task")).data.items.find((i: any) => i.id === df.id);
  assert.equal(b.by, "mira");
  assert.equal(b.source, "agent");
  assert.equal((await api.get("/os/api/jot?kind=dont-forget")).data.items.length, 0, "nothing lands in Bruce's daily list");
  assert.equal((await agent("DELETE", `/os/api/jot/${df.id}`)).status, 403);
  assert.equal((await agent("PATCH", `/os/api/jot/${df.id}`, { done: true })).status, 403);
  assert.equal((await agent("DELETE", `/os/api/agent/jot/${df.id}`)).status, 404);
  assert.equal((await agent("POST", `/os/api/agent/jot/${rem.id}/retry`)).status, 404);
  assert.equal((await agent("GET", "/os/api/jot")).status, 403);
  for (const x of (await api.get("/os/api/jot")).data.items) await api.del(`/os/api/jot/${x.id}`);
});

// ── voice ──────────────────────────────────────────────
test("speak it: the recording goes to Whisper, the words come back, and the audio isn't kept", async () => {
  const r = await api.raw("POST", "/os/api/jot/voice", new Uint8Array(randomBytes(6000)), { "content-type": "audio/webm;codecs=opus" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.text, "Remind me tomorrow at 9 to call the bank");
  assert.equal(W.calls, 2, "for the words, and for how they are written");
  assert.deepEqual(readdirSync(join(box.dir, "data", "jot-files")).filter((x) => x.startsWith(".voice")), [], "the temp audio is gone");
  W.fail = true;
  const bad = await api.raw("POST", "/os/api/jot/voice", new Uint8Array(randomBytes(6000)), { "content-type": "audio/mp4" });
  assert.equal(bad.status, 502);
  assert.match(bad.data.error, /^Couldn’t turn that into words/, "Whisper's own words stay in the log");
  W.fail = false;
  assert.equal((await api.raw("POST", "/os/api/jot/voice", new Uint8Array(10), { "content-type": "audio/webm" })).status, 400);
});
