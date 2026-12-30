// Share Portal Phase 2, review round 2 (2026-12-11): what a restricted reader gets of a task a pinned note opened (one
// projection, reads and write answers alike: T1), activity and pings about such a task (T2), an ended link brought back
// is a new link (T3), an error page carries no note (T5), voice notes in the OS's own store and its sweep (T6), a
// recording whose stated length isn't what it plays (T11), and pinned notes never pushed out by ordinary comments (T12).
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { TOKEN, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const OS = "os.harbor.test", SHARE = "projects.harbor.test";
const LIVE_HOST = "shop.harbor-live.test";
const PIN = "harbor-4821";
const VOICE = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures/voice", name));

let box: Box, srv: ChildProcess, project = "", api = "", harbor = "", sharePath = "", robin = "", bridgeKey = "", financeCookie = "";
let whisper: Server, env: NodeJS.ProcessEnv = {};

type Answer = { status: number; body: Buffer; text: string; headers: IncomingMessage["headers"] };
function raw(path: string, host: string, opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}) {
  return new Promise<Answer>((done, fail) => {
    const req = request({ host: "127.0.0.1", port: box.port, path, method: opts.method ?? "GET", agent: false, headers: { host, ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const body = Buffer.concat(chunks); done({ status: res.statusCode ?? 0, body, text: body.toString("utf8"), headers: res.headers }); });
    });
    req.on("error", fail);
    req.end(opts.body);
  });
}
const owner = (path: string, opts: { method?: string; body?: unknown } = {}) => raw(path, OS, {
  method: opts.method, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  headers: { cookie: `bwos=${TOKEN}${financeCookie ? `; ${financeCookie}` : ""}`, ...(opts.body === undefined ? {} : { "content-type": "application/json", origin: `https://${OS}` }) },
});
const json = (a: Answer) => JSON.parse(a.text);
function ok(a: Answer) { assert.equal(a.status, 200, a.text.slice(0, 300)); return json(a); }
const share = (path: string, cookie = "", opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}) =>
  raw(sharePath + path, SHARE, { ...opts, headers: { ...(cookie && { cookie }), ...opts.headers } });
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
async function signIn(name: string) {
  const r = await share("/sign-in", "", { method: "POST", body: form({ name, pin: PIN }), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return String(r.headers["set-cookie"]?.[0] ?? "").split(";")[0];
}
const B = "----bwos-r2-test";
const voicePost = (fields: Record<string, string>, name: string, data: Buffer, cookie: string) => {
  const parts = Object.entries(fields).map(([k, v]) => `--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("");
  const body = Buffer.concat([Buffer.from(`${parts}--${B}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${B}--\r\n`)]);
  return share("/pins", cookie, { method: "POST", body, headers: { "content-type": `multipart/form-data; boundary=${B}`, "sec-fetch-site": "same-origin" } });
};
const bridge = (path: string, method = "GET", body?: unknown) => raw(`/os/api/bridge/v1${path}`, OS, {
  method, body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: `Bearer ${bridgeKey}`, ...(body !== undefined && { "content-type": "application/json" }) },
});
const collab = async () => ok(await owner(`${api}/collab`));
const storeFile = () => join(box.dir, "data", "project-collab.json");
const voiceStore = () => join(box.dir, "data", "project-voice");
const voiceFiles = () => (existsSync(voiceStore()) ? readdirSync(voiceStore()).flatMap((d) => readdirSync(join(voiceStore(), d)).map((n) => join(voiceStore(), d, n))) : []);
async function until<T>(check: () => Promise<T | undefined | null | false>, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); }
  assert.fail(`timed out waiting for ${what}`);
}
const settled = () => until(async () => !(await collab()).comments.some((c: any) => c.pin?.transcriptStatus === "pending"), "the words to settle");
const financeHeaders = () => ({ cookie: `bwos=${TOKEN}${financeCookie ? `; ${financeCookie}` : ""}`, "content-type": "application/json", origin: `https://${OS}` });
const lockFinance = async () => {
  if (!json(await raw("/os/api/finance/lock", OS, { headers: financeHeaders() })).set) ok(await raw("/os/api/finance/lock/set", OS, { method: "POST", body: JSON.stringify({ pin: "4821" }), headers: financeHeaders() }));
  await raw("/os/api/finance/lock/lock", OS, { method: "POST", body: "{}", headers: financeHeaders() });
  financeCookie = "";
};
const unlockFinance = async () => {
  const r = await raw("/os/api/finance/lock/unlock", OS, { method: "POST", body: JSON.stringify({ pin: "4821" }), headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: `https://${OS}` } });
  ok(r);
  financeCookie = String([r.headers["set-cookie"] ?? []].flat()[0] ?? "").split(";")[0];
};
const liveId = async () => (await collab()).links.find((l: any) => l.title === "Harbor shop").id;

before(async () => {
  whisper = createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ success: true, text: "Spoken words about the menu." })); });
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  harbor = join(box.dir, "work", "Harbor Street Bakery");
  mkdirSync(join(harbor, "Web", "harbor-site"), { recursive: true });
  mkdirSync(join(harbor, "Shared"), { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
  writeFileSync(join(harbor, "Web", "harbor-site", "index.html"), "<!doctype html><title>Harbor Street</title><h1>HARBOR-HOME</h1>");
  configure(box, (c) => {
    c.allowedHosts = [OS];
    c.projects = { roots: [{ path: join(box.dir, "work"), kind: "client" }], shareBaseUrl: `https://${SHARE}`, siteAddresses: { [OS]: "*.harbor-previews.test", [SHARE]: "*.harbor-try.test" } };
  });
  env = { BWOS_WHISPER_URL: `http://127.0.0.1:${(whisper.address() as { port: number }).port}`, BWOS_TEST_PUBLIC_HOSTS: LIVE_HOST };
  srv = await start(box, env);
  project = json(await owner("/os/api/projects")).projects.find((p: any) => p.name === "Harbor Street Bakery").id;
  api = `/os/api/projects/${project}`;
  const live = ok(await owner(`${api}/links`, { method: "POST", body: { title: "Harbor shop", url: `https://${LIVE_HOST}/menu` } }));
  ok(await owner(`${api}/links/${live.id}`, { method: "PATCH", body: { preview: true } }));
  sharePath = "/share/p/" + ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, pin: PIN, collaboratorEnabled: true, showLinks: true, showTasks: true, showComments: true } })).token;
  robin = await signIn("Robin Typed");
  bridgeKey = ok(await owner(`${api}/bridge-keys`, { method: "POST", body: { label: "Avery", role: "collaborator" } })).key;
});
after(async () => {
  if (srv) await stop(srv);
  whisper?.close();
});

// ── T1: one restricted view of a pin-made task, for every restricted read and every write answer ──
test("T1: a project key gets a task a pinned note opened as its heading alone, read or changed", async () => {
  const target = `url:${await liveId()}`;
  const sent = json(await share("/pins", robin, { method: "POST", body: form({ target, viewport: "desktop", x: "30", y: "30", body: "T1-NOTE-WORDS", task: "1" }),
    headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } }));
  const full = (await collab()).tasks.find((t: any) => t.id === sent.pin.taskId);
  assert.match(full.note, /T1-NOTE-WORDS/, "the owner sees the whole task");
  const hidden = { kind: "unknown", name: null, role: "Unknown" };
  const expected = (t: any) => ({ id: t.id, project, title: "A pinned note on a page", note: "", status: t.status, assignee: null, priority: t.priority,
    createdBy: "", createdAt: t.createdAt, updatedBy: "", updatedAt: t.updatedAt, hidden: true });
  // Reads add source labels, writes return the plain task. Neither can name anyone.
  const read = { ...expected(full), creator: hidden, lastEditor: hidden, noteSource: hidden, source: hidden };
  assert.deepEqual(ok(await bridge("/tasks")).tasks.find((t: any) => t.id === full.id), read);
  assert.deepEqual(ok(await bridge("/project")).tasks.find((t: any) => t.id === full.id), read);
  // a key's change answers with the same view, never the stored task
  const changed = ok(await bridge(`/tasks/${full.id}`, "PATCH", { status: "claimed" }));
  const now = (await collab()).tasks.find((t: any) => t.id === full.id);
  assert.deepEqual(changed, expected(now));
  const done = ok(await bridge(`/tasks/${full.id}`, "PATCH", { status: "done", note: "Fixed it" }));
  assert.deepEqual(done, expected((await collab()).tasks.find((t: any) => t.id === full.id)));
  // the handoff a key reads: the heading only
  const hand = ok(await bridge("/handoff"));
  assert.doesNotMatch(JSON.stringify(hand), /T1-NOTE-WORDS|Pinned note on/);
  assert.doesNotMatch(JSON.stringify(hand.handoff.tasks), /Harbor shop|Robin Typed/);
});

// ── T2: activity and pings about a pin-made task keep the note's place ──
test("T2: changing, commenting on or removing a pin-made task, and an owner's pin that pings, tell project keys nothing of it", async () => {
  const target = `url:${await liveId()}`;
  const mine = ok(await owner(`${api}/pins`, { method: "POST", body: { target, viewport: "phone", x: "10", y: "80", body: "T2-OWNER-WORDS", task: true, notify: "all" } }));
  const task = (await collab()).tasks.find((t: any) => t.id === mine.pin.taskId);
  // a key finishes it, comments on it (telling everyone), and the owner reopens it telling everyone
  ok(await bridge(`/tasks/${task.id}`, "PATCH", { status: "done" }));
  ok(await bridge("/comments", "POST", { body: "T2-KEY-COMMENT", targetType: "task", targetId: task.id, notify: "all" }));
  ok(await owner(`${api}/tasks/${task.id}`, { method: "PATCH", body: { status: "open", notify: "all" } }));
  const activity = JSON.stringify(ok(await bridge("/activity")));
  const PRIVATE = /T2-OWNER-WORDS|Pinned note on|note on “Harbor shop”/;
  assert.doesNotMatch(activity, PRIVATE, activity.slice(0, 600));
  const pings = JSON.stringify(ok(await bridge("/pings")));
  assert.doesNotMatch(pings, PRIVATE, pings.slice(0, 600));
  assert.match(pings, /A pinned note on a page/i, "a ping names it only as a pinned note");
  // the owner removes it: that line stays the owner's too
  ok(await owner(`${api}/tasks/${task.id}`, { method: "DELETE" }));
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/activity"))), PRIVATE);
  // the owner's own view keeps the whole story
  const all = JSON.stringify((await collab()).activity);
  assert.match(all, /Pinned note on Harbor shop/);
});

// ── T5: an error page carries no pinned note at all ──
test("T5: a signed-in visitor's error page has no note, name, words, voice or task details", async () => {
  const target = `url:${await liveId()}`;
  const sent = json(await voicePost({ target, viewport: "desktop", x: "60", y: "60", body: "T5-PIN-WORDS", task: "1" }, "t5.webm", VOICE("short.webm"), robin));
  assert.equal(sent.ok, true);
  await settled();
  // signed in, all's well: the note is on the page
  assert.match((await share("", robin)).text, /T5-PIN-WORDS/);
  // a refused form (an empty comment): the page drawn for it shows none of the note
  const refused = await share("/comments", robin, { method: "POST", body: form({ body: "" }), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.equal(refused.status, 400);
  const body = refused.text;
  for (const bad of [/T5-PIN-WORDS/, /Spoken words about the menu/, /\/pins\/[a-f0-9-]{36}\/audio/, /class="voice-len"/, /Pinned note on/, /Pinned on Harbor/, /class="pin-ref"/])
    assert.doesNotMatch(body, bad);
  assert.match(body, /A pinned note on a page/, "the task it opened keeps its heading only");
});

// ── T3: an ended link brought back is a new link ──
test("T3: extending or clearing the date of an ended link makes a new link, with Billing off, even with Finance locked", async () => {
  await lockFinance(); // (sets the Finance PIN the first time)
  await unlockFinance();
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  await lockFinance();
  const end = () => {
    const store = JSON.parse(readFileSync(storeFile(), "utf8"));
    const scope = store.scopes.find((s: any) => s.path.endsWith("Harbor Street Bakery"));
    scope.share.expiresAt = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(storeFile(), JSON.stringify(store));
  };
  end();
  const old = sharePath;
  assert.equal((await share("")).status, 410, "ended");
  // any other change leaves it ended (no quiet comeback)
  const same = ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showTasks: true } }));
  assert.equal("/share/p/" + same.token, old);
  assert.equal((await share("")).status, 410);
  // extending it: a new link, Billing off, the old one gone
  const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const renewed = ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, expiresAt: until } }));
  assert.notEqual("/share/p/" + renewed.token, old);
  assert.equal(renewed.showBilling, false);
  assert.notEqual((await raw(old, SHARE)).status, 200);
  sharePath = "/share/p/" + renewed.token;
  assert.equal((await share("")).status, 200);
  // ended again and the date cleared: another new link
  end();
  const cleared = ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, expiresAt: null } }));
  assert.notEqual(cleared.token, renewed.token);
  assert.equal(cleared.expiresAt, null);
  sharePath = "/share/p/" + cleared.token;
  assert.equal((await share("")).status, 200);
  assert.equal(cleared.hasPin, true, "its PIN kept, as the phone keeps it");
  robin = await signIn("Robin Typed");
  await unlockFinance();
});

// ── T11: a recording's stated length must be what it plays ──
test("T11: a recording whose container says 10 s but plays 100 s is refused", async () => {
  const lying = Buffer.from(VOICE("long.webm"));
  const at = lying.indexOf(Buffer.from([0x44, 0x89, 0x88]));
  assert.ok(at > 0);
  lying.writeDoubleBE(10_000, at + 3);
  const before = voiceFiles();
  const r = await voicePost({ target: `url:${await liveId()}`, viewport: "phone", x: "5", y: "5", body: "" }, "lying.webm", lying, robin);
  assert.equal(r.status, 415, r.text.slice(0, 200));
  assert.deepEqual(voiceFiles(), before);
});

// ── T12: ordinary comments never push a pinned note out ──
test("T12: at the comment cap the oldest ordinary comment makes way; with only pinned notes left, a comment is refused", async () => {
  await settled();
  const target = await liveId();
  const write = (comments: unknown[]) => {
    const store = JSON.parse(readFileSync(storeFile(), "utf8"));
    const scope = store.scopes.find((s: any) => s.path.endsWith("Harbor Street Bakery"));
    scope.comments = comments;
    writeFileSync(storeFile(), JSON.stringify(store));
  };
  const at = new Date().toISOString();
  const pinned = (i: number) => ({ id: `0000${String(i).padStart(4, "0")}-0000-4000-8000-000000000000`, project, body: `PINNED-${i}`, by: "Robin", via: "link", targetType: "project",
    targetId: null, itemId: null, createdAt: at, pin: { targetType: "url", targetId: target, viewport: "desktop", x: 1, y: 1 } });
  const plain = { id: "0000aaaa-0000-4000-8000-000000000000", project, body: "OLDEST-ORDINARY", by: "Bruce", via: "owner", targetType: "project", targetId: null, itemId: null, createdAt: at };
  // 499 pinned notes and one ordinary comment, the oldest
  write([...Array.from({ length: 499 }, (_, i) => pinned(i)), plain]);
  ok(await owner(`${api}/comments`, { method: "POST", body: { body: "NEW-ONE" } }));
  let comments = (await collab()).comments;
  assert.equal(comments.length, 500);
  assert.ok(!comments.some((c: any) => c.body === "OLDEST-ORDINARY"), "the ordinary one made way");
  assert.equal(comments.filter((c: any) => c.pin).length, 499, "every pinned note stayed");
  // 500 pinned notes: nothing may make way, so it's refused in plain words
  write(Array.from({ length: 500 }, (_, i) => pinned(i)));
  const full = await owner(`${api}/comments`, { method: "POST", body: { body: "NO-ROOM" } });
  assert.equal(full.status, 409);
  assert.match(json(full).error, /pinned notes/);
  comments = (await collab()).comments;
  assert.equal(comments.length, 500);
  assert.ok(comments.every((c: any) => c.pin));
  write([]);
});

// ── T6: voice notes live in the OS's own store; the sweep ──
test("T6: a recording is in no project folder and no shared reader; the start sweep takes only files no note owns, an hour on", async () => {
  const target = `url:${await liveId()}`;
  const sent = json(await voicePost({ target, viewport: "phone", x: "20", y: "20", body: "" }, "t6.webm", VOICE("short.webm"), robin));
  await settled();
  const mine = voiceFiles().find((f) => f.endsWith(`/${sent.pin.id}.weba`));
  assert.ok(mine, "kept under the note's own id");
  // nothing in the project's folders, the share page's files, the bridge's files or the OS's Latest
  const inbox = join(harbor, "Shared", "Inbox");
  assert.ok(!existsSync(inbox) || !readdirSync(inbox).some((n) => /voice|weba/i.test(n)));
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/files"))), /weba|Voice note/);
  assert.doesNotMatch(JSON.stringify(ok(await owner(`${api}/latest`))), /weba|Voice note/);
  // the sweep, at the next start: an hour-old file no note owns goes; a fresh one and the note's own stay
  const dir = join(mine!, "..");
  const orphanOld = join(dir, "11111111-1111-4111-8111-111111111111.weba"), orphanNew = join(dir, "22222222-2222-4222-8222-222222222222.weba");
  const tempOld = join(dir, ".voice-33333333-3333-4333-8333-333333333333.tmp"), stranger = join(dir, "not-a-voice-note.txt");
  for (const f of [orphanOld, orphanNew, tempOld, stranger]) writeFileSync(f, "x");
  const hours = (Date.now() - 2 * 3_600_000) / 1000;
  for (const f of [orphanOld, tempOld, stranger, mine!]) utimesSync(f, hours, hours);
  await stop(srv);
  srv = await start(box, env);
  await until(async () => !existsSync(orphanOld), "the sweep");
  assert.ok(!existsSync(tempOld), "a temp file a stop left goes too");
  assert.ok(existsSync(orphanNew), "a file under an hour old stays");
  assert.ok(existsSync(mine!), "the note's own stays, however old");
  assert.ok(existsSync(stranger), "only the store's own kinds of file are ever taken");
  // records that can't be read: the sweep touches nothing
  await stop(srv);
  const good = readFileSync(storeFile(), "utf8");
  writeFileSync(storeFile(), "{ not json");
  utimesSync(orphanNew, hours, hours);
  srv = await start(box, env);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(existsSync(orphanNew) && existsSync(mine!), "nothing taken while the records can't be read");
  // records that parse but hold a row that can’t be walked: the OS still starts, and nothing is taken (the lead’s check)
  await stop(srv);
  const odd = JSON.parse(good);
  odd.scopes.push(null);
  writeFileSync(storeFile(), JSON.stringify(odd));
  srv = await start(box, env);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await raw("/os/login", OS)).status, 200, "the OS started");
  assert.ok(existsSync(orphanNew) && existsSync(mine!), "nothing taken while a record can’t be walked");
  await stop(srv);
  writeFileSync(storeFile(), good);
  srv = await start(box, env);
  robin = await signIn("Robin Typed");
  // the note deleted: exactly its own file goes
  ok(await owner(`${api}/comments/${sent.pin.id}`, { method: "DELETE" }));
  assert.ok(!existsSync(mine!));
  // (the hour-old orphan: the next start's sweep)
});

// ── T10: trouble with the words never undoes a saved note ──
test("T10: a spool that can't be made leaves the note and its recording saved", async () => {
  const spool = join(box.dir, "data", "voice-spool");
  await stop(srv);
  // something that isn't a folder where the spool goes
  if (existsSync(spool)) for (const n of readdirSync(spool)) writeFileSync(join(spool, n), "");
  const { rmSync } = await import("node:fs");
  rmSync(spool, { recursive: true, force: true });
  writeFileSync(spool, "not a folder");
  srv = await start(box, env);
  robin = await signIn("Robin Typed");
  const r = await voicePost({ target: `url:${await liveId()}`, viewport: "phone", x: "70", y: "70", body: "" }, "t10.webm", VOICE("short.webm"), robin);
  assert.equal(r.status, 200, r.text.slice(0, 200));
  const sent = json(r);
  const p = await until(async () => ok(await share(`/pins?target=${encodeURIComponent(`url:${await liveId()}`)}`, robin)).pins.find((x: any) => x.id === sent.pin.id && x.transcriptStatus !== "pending"), "the words' state");
  assert.equal(p.audio, true, "the recording stays on the note");
  assert.equal((await share(`/pins/${sent.pin.id}/audio`, robin)).status, 200);
  rmSync(spool, { force: true });
});
