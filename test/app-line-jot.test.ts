// The phone's Jot and "Needs you" over the local line, against the real server with made-up data: the extra jot
// fields, the finished list, a long list in parts, every kind of edit and refusal, deleting, an approval split into
// its pieces, one that can't be reviewed on a phone, a question split into a line and the rest (only for an app that
// asks for the pieces), and the yes check for an unseen request. The OS here keeps its clock in a zone that is not
// UTC. The approvals store is seeded the way the owner-action-center plugin writes it (see approvals.test.ts).
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { connectLocal } from "../server/app-line/local.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const REPO = resolve(import.meta.dirname, "..");
const PY = execFileSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
const API = "/os/api/app-line", fakeLocalKey = "47".repeat(32);
const SCOUT_KEY = "scout-key-" + "s".repeat(30); // an agent with no Hermes profile: its asks are only recorded
const NOW = Date.now() / 1000;
const hex = (n: number) => Array.from({ length: n }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("");
const key = () => generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!;
const fakeKey = "sk-test-" + "a".repeat(24);
// The OS's own time zone: five and a half hours ahead of UTC all year, so a time read in the wrong zone shows.
const ZONE = "Asia/Kolkata", OFFSET = "+05:30", AHEAD = 5.5 * 3600_000;
const zoneDay = (at = Date.now()) => new Date(at + AHEAD).toISOString().slice(0, 10);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

let box: Box, srv: ChildProcess, owner: ReturnType<typeof client>, store: string, holder: ChildProcess;
let peer: Awaited<ReturnType<typeof connect>>, device: string;
const call = (m: string, p: unknown = {}) => peer.call(device, m, p);
const agent = (path: string, body: unknown, bearer = AGENT_KEY) => owner.raw("POST", path, body, { authorization: "Bearer " + bearer });

async function connect(path: string) {
  const ws = await connectLocal(path, API + "/local", "os", fakeLocalKey);
  const frames: any[] = [], callbacks = new Set<() => void>();
  ws.on("message", (raw) => { frames.push(JSON.parse(raw.toString())); for (const cb of callbacks) cb(); });
  let count = 0;
  const wait = (fn: (frame: any) => boolean) => new Promise<any>((done, reject) => {
    const timer = setTimeout(() => { callbacks.delete(check); reject(new Error("No matching frame in time")); }, 10_000);
    function check() { const frame = frames.find(fn); if (frame) { clearTimeout(timer); callbacks.delete(check); done(frame); } }
    callbacks.add(check);
    check();
  });
  return {
    ws,
    async frame(payload: object) { const id = String(++count); ws.send(JSON.stringify({ id, ...payload })); return wait((f) => f.id === id); },
    async call(to: string, m: string, p: unknown = {}) {
      const id = String(++count);
      ws.send(JSON.stringify({ device: to, req: { t: "req", id, m, p } }));
      return (await wait((f) => f.res?.id === id)).res;
    },
  };
}

// ── the approvals store, as the plugin writes it ─────────
type Row = { id: string; request_id: string; digest: string; created: number; expires: number; primary_text: string; details: string };
const primary = (id: string, cmd: string, more = "") => `Approval requested\nAction: Restart the sample site.\nImpact: service availability\nWhy this paused: Piper wants the new price list loaded\nExact command (secrets redacted):\n    ${cmd}\n${more}Approve once: use Piper's /approve with scope ${id}\nDeny: use Piper's /deny with scope ${id}\nExpires 21:29:03 UTC`;
const details = (cmd: string) => `Approval details\nRequested operations: Restart the sample site.\nImpact: service availability\nWhy this paused: Piper wants the new price list loaded\nExact command (secrets redacted):\n    ${cmd}\nRecovery/backup: unknown unless the command itself shows one.\n`;
const db = () => new DatabaseSync(join(store, "routing.sqlite3"));
function request(cmd: string, more = ""): Row {
  const id = "OA-" + hex(24);
  const row = { id, request_id: hex(32).toLowerCase(), digest: hex(64).toLowerCase(), created: NOW - 60, expires: NOW + 540, primary_text: primary(id, cmd, more), details: details(cmd) };
  const d = db();
  d.prepare("insert into routing_requests (id, request_id, digest, created, expires, status, primary_text, details, discord) values (?,?,?,?,?,'pending',?,?,'sent:1')")
    .run(row.id, row.request_id, row.digest, row.created, row.expires, row.primary_text, row.details);
  d.close();
  writeFileSync(join(store, `${id}.lock`), "");
  return row;
}
const stored = (id: string) => { const d = db(); const r = d.prepare("select status, resolver from routing_requests where id = ?").get(id) as any; d.close(); return r; };
// the waiting agent holds each request's lock for as long as it waits, as the gateway does
async function hold(ids: string[]) {
  const code = "import fcntl,sys,time\nfs=[open(p,'wb') for p in sys.argv[1:]]\nfor f in fs: fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)\nprint('ready',flush=True)\ntime.sleep(3600)";
  const child = spawn(PY, ["-c", code, ...ids.map((id) => join(store, `${id}.lock`))], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((done, reject) => { child.stdout!.once("data", () => done()); child.once("exit", (c) => reject(new Error(`lock holder exited ${c}`))); });
  return child;
}

const R: Record<string, Row> = {};
const COMMAND = "systemctl --user restart sample-site";

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  store = join(home, "owner_action_center_v2");
  mkdirSync(join(home, "plugins", "owner-action-center"), { recursive: true });
  copyFileSync(join(REPO, "test", "fixtures", "oac-routing.py"), join(home, "plugins", "owner-action-center", "routing.py"));
  mkdirSync(join(home, "hermes-agent", "venv", "bin"), { recursive: true });
  symlinkSync(PY, join(home, "hermes-agent", "venv", "bin", "python"));
  writeFileSync(join(home, "config.yaml"), `approvals:\n  mode: smart\n  timeout: 600\nsecurity:\n  approval:\n    transport: owner-action-center\nplugins:\n  enabled:\n  - owner-action-center\nowner_action_center:\n  store: ${store}\n`);
  execFileSync(PY, ["-I", "-B", "-c", `import importlib.util as u; s=u.spec_from_file_location("r", ${JSON.stringify(join(home, "plugins", "owner-action-center", "routing.py"))}); m=u.module_from_spec(s); s.loader.exec_module(m); m.Store(${JSON.stringify(store)})`]);
  R.whole = request(COMMAND);
  R.link = request("curl -fsS https://sample.example/hook");
  R.doc = request("print quote.docx");
  R.cut = request(COMMAND, "[preview truncated]\n");
  R.later = request("systemctl --user restart sample-mailer"); // the phone answers this one without ever being shown it
  R.changed = request("systemctl --user restart sample-queue");
  // the older one-line layout: a second line of the command sits under "Technical command:", so the first is not all of it
  R.older = request("unused");
  const d = db();
  d.prepare("update routing_requests set primary_text = ?, details = ? where id = ?").run("Restart the sample printer.\nImpact: service availability",
    "Requested operations: Restart the sample printer.\nTechnical command: systemctl --user stop sample-printer\nsystemctl --user start sample-printer\nRationale: the queue is stuck\n", R.older.id);
  // two texts that don't agree: the preview shows one line as the command, the details carry a second line under it
  R.mixed = request("echo one");
  d.prepare("update routing_requests set details = ? where id = ?").run("Requested operations: Print two lines.\nTechnical command: echo one\necho two\nRationale: a made-up example\n", R.mixed.id);
  d.close();
  R.gap = request("echo one\n\n    echo two"); // an empty line inside the command: what the block shows up to it is not all of it
  R.lines = request("echo one\n    echo two"); // two lines, both in the block and nothing after: whole
  holder = await hold(Object.values(R).map((row) => row.id));

  configure(box, (c) => {
    c.instance = { product: "Sample OS", owner: "Sample owner" };
    c.features = { appLine: true };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Piper", role: "Runs the board" }, { id: "helper", name: "Robin" }] };
    c.jot = { timezone: ZONE };
  });
  srv = await start(box, { BWOS_HERMES_HOME: home, BWOS_APP_LINE_DEV: "1", BWOS_APP_LINE_LOCAL_KEY: fakeLocalKey,
    BWOS_AGENT_KEYS: `piper:${AGENT_KEY},scout:${SCOUT_KEY}` });
  owner = client(box);
  peer = await connect(join(box.dir, "data", "app-line", "sockets", "os.sock"));
  const { data: issued } = await owner.post(API + "/pair");
  const phoneKey = key();
  const paired = await peer.frame({ pair: { code: issued.pairing.code, deviceKey: phoneKey, deviceName: "Site walk phone", platform: "ios" }, verifiedKey: phoneKey });
  device = paired.paired.deviceId;
  assert.equal((await owner.post(API + "/waiting/" + device, { action: "approve", check: paired.paired.check })).status, 200);
  const boot = (await call("boot", { protocol: 0, platform: "ios", app: "sample" })).r;
  assert.ok(boot.has.includes("jot") && boot.has.includes("approvals"), JSON.stringify(boot.has));
});
after(async () => { peer?.ws.terminate(); holder?.kill(); if (srv) await stop(srv); });

// a list as an app that follows `next` gathers it (`v: 2`): the first part, then every `next` in turn
const parts = async (p: Record<string, unknown> = {}) => {
  const got: any[] = [];
  for (let cursor: string | undefined; ; cursor = got.at(-1).next) {
    const res = await call("jot.list", cursor ? { v: 2, ...p, cursor } : { v: 2, ...p });
    assert.equal(res.ok, true, JSON.stringify(res.error));
    assert.ok(bytes(res) < 400_000, `an answer of ${bytes(res)} bytes is too large for the line`);
    got.push(res.r);
    if (!res.r.next) return got;
  }
};
const list = async (p: Record<string, unknown> = {}) => { const got = await parts(p); return { ...got[0], items: got.flatMap((part) => part.items) }; };
const ids = (items: any[]) => items.map((item) => item.id as string);
const osItem = async (id: string) => (await owner.get("/os/api/jot?q=")).data.items.find((i: any) => i.id === id)
  ?? (await owner.get("/os/api/jot?kind=archive")).data.items.find((i: any) => i.id === id);
const refusal = async (p: unknown, kind = "failed") => {
  const res = await call("jot.tick", p);
  assert.equal(res.ok, false, JSON.stringify(p));
  assert.equal(res.error.kind, kind, JSON.stringify(res.error));
  assert.doesNotMatch(res.error.say, /[_{}]|\b(?:null|undefined|dueAt|ISO)\b|couldn't read|must be/, "plain words only");
  return res.error.say as string;
};
const edit = async (p: unknown) => { const res = await call("jot.tick", p); assert.deepEqual(res, { t: "res", id: res.id, ok: true, r: {} }, JSON.stringify(p)); };

test("a jot carries who filed it, when, its pin, its pictures, its state and today's flag; the old fields stay", { timeout: 30_000 }, async () => {
  const mine = (await call("jot.add", { kind: "task", text: "Call Nadia back" })).r.item;
  assert.deepEqual([mine.by, mine.pinned, mine.files, mine.state, mine.done], [null, false, [], null, false]);
  assert.ok(Math.abs(Date.parse(mine.created) - Date.now()) < 60_000);
  const filed = await agent("/os/api/agent/jot", { kind: "task", text: "Lantern | Confirm flyer printing status. If still outstanding, use the approved file." });
  assert.equal(filed.status, 200, JSON.stringify(filed.data));
  const unknown = await agent("/os/api/agent/jot", { kind: "note", text: "Millbrook quote is ready to read" }, SCOUT_KEY);
  const note = (await owner.post("/os/api/jot", { kind: "note", text: "Harbor Street Bakery sign sketch" })).data;
  const picture = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#feb019" } }).png().toBuffer();
  assert.equal((await owner.raw("POST", `/os/api/jot/${note.id}/files?name=sign-sketch`, new Uint8Array(picture), { "content-type": "image/png" })).status, 200);
  const weekdays = (await owner.post("/os/api/jot", { kind: "dont-forget", text: "Water the plants", days: 62 })).data;
  const daily = (await owner.post("/os/api/jot", { kind: "dont-forget", text: "Lock the gate" })).data;
  const remind = (await call("jot.add", { kind: "remind", text: "Send Tomas the invoice", when: "tomorrow 9am" })).r.item;
  const secret = (await owner.post("/os/api/jot", { kind: "note", text: "Sample sign-in value " + fakeKey })).data;
  await owner.post("/os/api/jot", { kind: "clip", text: "A copied line" });

  const got = await list();
  assert.equal(got.edits, true);
  const by = (id: string) => got.items.find((item: any) => item.id === id);
  for (const item of got.items) {
    for (const field of ["id", "kind", "text", "when", "done", "project"]) assert.ok(field in item, `${field} stays on every jot`);
    assert.equal(typeof item.created, "string");
    assert.equal(typeof item.pinned, "boolean");
    assert.ok(Array.isArray(item.files));
    assert.ok(["note", "task", "remind", "dont-forget"].includes(item.kind), "the clipboard stays off the phone");
  }
  assert.equal(by(filed.data.id).by, "Piper", "an agent's key name becomes its display name");
  assert.equal(by(unknown.data.id).by, "Scout");
  assert.equal(by(note.id).by, null);
  assert.equal(by(mine.id).today, undefined, "only a don't-forget says whether it is on today");
  assert.deepEqual([by(weekdays.id).state, by(weekdays.id).today], ["Weekdays", ![0, 6].includes(new Date(Date.now() + AHEAD).getUTCDay())]);
  assert.deepEqual([by(daily.id).state, by(daily.id).today], [null, true]);
  assert.equal(by(remind.id).when, remind.when);
  assert.equal(by(remind.id).state, null, "a reminder still waiting has nothing to say");
  assert.ok(!by(secret.id).text.includes(fakeKey) && by(secret.id).text.includes("[redacted]"));

  // how a reminder's delivery went, in words; the sender's own error never leaves the OS
  const jots = new DatabaseSync(join(box.dir, "data", "jot.sqlite"));
  const delivery = async (status: string, error: string | null = null) => {
    jots.prepare("update items set remind_status = ?, reminded_at = ?, remind_error = ? where id = ?").run(status, status === "sent" ? new Date().toISOString() : null, error, remind.id);
    const item = (await list()).items.find((row: any) => row.id === remind.id);
    assert.ok(!JSON.stringify(item).includes("ECONNREFUSED"));
    return item.state;
  };
  try {
    jots.exec("pragma busy_timeout = 3000");
    assert.match(await delivery("sent"), /^Sent \d{1,2}:\d{2} [AP]M$/);
    assert.equal(await delivery("retrying", "connect ECONNREFUSED 127.0.0.1:9"), "Could not send yet, trying again");
    assert.equal(await delivery("failed", "connect ECONNREFUSED 127.0.0.1:9 (gave up after 3 tries)"), "Could not send");
    assert.equal(await delivery("scheduled"), null);
  } finally { jots.close(); }

  const [file] = by(note.id).files;
  assert.deepEqual([file.kind, file.mime, file.name, file.where, file.size], ["picture", "image/png", "sign-sketch.png", "Jot", picture.length]);
  const opened = (await call("files.open", { ref: file.ref })).r;
  assert.deepEqual([opened.view.as, opened.view.mime], ["media", "image/png"]);
  const part = await peer.frame({ device, pull: { transfer: opened.view.transfer, seq: 0 } });
  assert.ok(Buffer.from(part.data, "base64").equals(picture) && part.last, "the phone gets the picture's own bytes");
  assert.equal((await list()).items.find((item: any) => item.id === note.id).files[0].ref, file.ref, "the same picture keeps its ref");
  const hit = (await call("search", { q: "bakery sign", in: ["jot"] })).r.hits[0];
  assert.deepEqual([hit.item.id, hit.item.files[0].ref], [note.id, file.ref]);

  assert.equal((await owner.put("/os/api/features", { files: false })).status, 200);
  assert.deepEqual((await list()).items.find((item: any) => item.id === note.id).files, [], "pictures follow the Files switch like every other file");
  assert.equal((await call("files.open", { ref: file.ref })).error.kind, "off");
  assert.equal((await owner.put("/os/api/features", { files: true })).status, 200);
  const stale = (await list()).items.find((item: any) => item.id === note.id).files[0];
  assert.equal((await owner.del(`/os/api/jot/${note.id}/files/${(await osItem(note.id)).files[0].id}`)).status, 200);
  assert.equal((await call("files.open", { ref: stale.ref })).error.kind, "not-found", "a picture taken off its jot no longer opens");
});

test("Today shows who made a don't-forget and only the reminders due that day in the OS's time zone", { timeout: 30_000 }, async () => {
  const daily = (await owner.post("/os/api/jot", { kind: "dont-forget", text: "Check the till", time: "09:00" })).data;
  const rows = new DatabaseSync(join(box.dir, "data", "jot.sqlite"));
  const ids: string[] = [];
  try {
    rows.exec("pragma busy_timeout = 3000");
    rows.prepare("update items set source = 'agent', by = 'piper' where id = ?").run(daily.id);
    for (const offset of [-1, 0, 1]) {
      const day = zoneDay(Date.now() + offset * 86_400_000);
      const id = (await owner.post("/os/api/jot", { kind: "remind", text: "Check the sample orders", when: "tomorrow 9am" })).data.id;
      rows.prepare("update items set due_at = ? where id = ?").run(new Date(day + "T00:05:00" + OFFSET).toISOString(), id);
      ids.push(id);
    }
    for (const v of [undefined, 2]) {
      const today = (await call("today.get", { v })).r;
      assert.equal(today.dontForget.find((item: { id: string }) => item.id === daily.id).by, "Piper");
      assert.deepEqual(today.reminders.filter((item: { id: string }) => ids.includes(item.id)).map((item: { id: string }) => item.id), [ids[1]]);
    }
    const jots = (await list()).items;
    assert.ok(ids.every((id) => jots.some((item: { id: string }) => item.id === id)));
  } finally {
    for (const id of [daily.id, ...ids]) await owner.del("/os/api/jot/" + id);
    rows.close();
  }
});

test("the Jot fact counts All as the phone shows it", async () => {
  const made: string[] = [];
  const add = async (kind: string, when?: string) => {
    const answer = await call("jot.add", { kind, text: "Count this sample jot", when });
    assert.ok(answer.ok, JSON.stringify(answer.error));
    made.push(answer.r.item.id);
    return answer.r.item.id as string;
  };
  try {
    const reminder = await add("remind", "tomorrow 9am");
    const daily = await add("dont-forget");
    const task = await add("task");
    for (const id of [reminder, daily, task]) assert.deepEqual((await call("jot.tick", { id, done: true })).r, {});
    const items = (await list()).items;
    assert.equal(items.find((item: any) => item.id === reminder)?.done, true, "the existing reminder list response is preserved");
    assert.equal(items.find((item: any) => item.id === daily)?.done, true, "the checked daily jot still shows in All");
    assert.ok(!ids(items).includes(task), "finished tasks are on the separate Done list");
    // All shows every note and daily jot, plus reminders and tasks that are still open.
    const shown = items.filter((item: any) => !item.done || item.kind === "note" || item.kind === "dont-forget");
    const area = (await call("os.areas")).r.areas.find((area: { id: string }) => area.id === "jot");
    assert.equal(area.fact, shown.length === 1 ? "1 jot" : `${shown.length} jots`);
  } finally {
    for (const id of made) await owner.del("/os/api/jot/" + id);
  }
});

test("the finished list: done tasks only, newest first; the open list leaves them out", { timeout: 30_000 }, async () => {
  const first = (await call("jot.add", { kind: "task", text: "Order the menu boards" })).r.item;
  const second = (await call("jot.add", { kind: "task", text: "Book the site walk" })).r.item;
  const open = (await call("jot.add", { kind: "task", text: "Still to do" })).r.item;
  await edit({ id: first.id, done: true });
  await new Promise((done) => setTimeout(done, 15));
  await edit({ id: second.id, done: true });
  const done = await list({ done: true });
  assert.equal(done.edits, true);
  assert.deepEqual(done.items.map((item: any) => item.id), [second.id, first.id]);
  assert.ok(done.items.every((item: any) => item.done && item.kind === "task"));
  const still = ids((await list()).items);
  assert.ok(still.includes(open.id) && !still.includes(first.id) && !still.includes(second.id));
  assert.equal((await call("jot.list", { done: "yes" })).error.kind, "failed");
  await edit({ id: first.id, done: false });
  assert.deepEqual((await list({ done: true })).items.map((item: any) => item.id), [second.id]);
  await edit({ id: second.id, kind: "note" });
  assert.equal((await list()).items.find((item: any) => item.id === second.id).done, false, "a finished task that moves is open again");
});

test("editing a jot from the phone: words, list, pin and time, each through Jot's own rules", { timeout: 30_000 }, async () => {
  const task = (await call("jot.add", { kind: "task", text: "Record the voice for the Building video" })).r.item;
  await edit({ id: task.id, text: "  Record the voice for the Building video. 2 seconds quiet first.  " });
  assert.equal((await osItem(task.id)).text, "Record the voice for the Building video. 2 seconds quiet first.");
  await edit({ id: task.id, pinned: true });
  assert.equal((await list()).items[0].id, task.id, "a pinned jot leads its list");
  await edit({ id: task.id, pinned: false });
  await edit({ id: task.id, pinned: false }); // the same change again (a resend) is no error
  await edit({ id: task.id, kind: "task" });

  assert.match(await refusal({ id: task.id, kind: "remind" }), /Pick a time/);
  assert.match(await refusal({ id: task.id, when: "tomorrow 9am" }), /Only a reminder or a don't-forget has a time/);
  await edit({ id: task.id, when: null });
  const soon = new Date(Date.now() + 2 * 3600_000).toISOString();
  await edit({ id: task.id, kind: "remind", when: soon });
  let now = await osItem(task.id);
  assert.deepEqual([now.kind, now.dueAt, now.remind.status], ["remind", soon, "scheduled"]);
  await edit({ id: task.id, when: "tomorrow 9am" });
  now = await osItem(task.id);
  const tomorrow = zoneDay(Date.now() + 86_400_000), nine = new Date(tomorrow + "T09:00:00" + OFFSET).toISOString();
  assert.equal(now.dueAt, nine, "words are read by Jot's own parser, in the OS's time zone");
  assert.match(await refusal({ id: task.id, when: new Date(Date.now() - 3600_000).toISOString() }), /already passed/);
  assert.match(await refusal({ id: task.id, when: null }), /A reminder needs a time/);
  assert.match(await refusal({ id: task.id, when: "whenever it suits" }), /wasn't clear/);
  assert.match(await refusal({ id: task.id, when: tomorrow + "T09:00" }), /wasn't clear/, "a time with no offset is not guessed at");
  assert.match(await refusal({ id: task.id, when: 5 }), /wasn't clear/);
  assert.equal((await osItem(task.id)).dueAt, nine, "a refused change leaves the jot as it was");
  await edit({ id: task.id, done: true });
  const today = (await call("today.get")).r;
  assert.ok(!today.reminders.some((item: any) => item.id === task.id), "a reminder marked done leaves Today, as on the OS");
  await edit({ id: task.id, kind: "task", done: false });
  now = await osItem(task.id);
  assert.deepEqual([now.kind, now.dueAt, now.doneAt], ["task", null, null]);

  await edit({ id: task.id, kind: "dont-forget", when: "by 9am" });
  assert.equal((await osItem(task.id)).daily.time, "09:00");
  await edit({ id: task.id, when: "2031-03-04T17:45:00+02:00" });
  assert.equal((await osItem(task.id)).daily.time, "21:15", "an exact time gives the clock it shows in the OS's time zone");
  await edit({ id: task.id, when: null });
  assert.equal((await osItem(task.id)).daily.time, null);
  await edit({ id: task.id, done: true });
  assert.equal((await list()).items.find((item: any) => item.id === task.id).done, true);
  await edit({ id: task.id, kind: "note" });

  assert.match(await refusal({ id: task.id, done: true }), /can't be checked off/);
  assert.match(await refusal({ id: task.id }), /Choose what to change/);
  assert.match(await refusal({ id: task.id, kind: "clip" }), /Choose Note, Task, Remind me or Don't forget/);
  assert.match(await refusal({ id: task.id, pinned: "yes" }), /stays on top/);
  assert.match(await refusal({ id: task.id, text: "   " }), /Write something first/);
  assert.match(await refusal({ id: task.id, text: "x".repeat(20_001) }), /shorter/);
  assert.match(await refusal({ id: "nothing-here", done: true }, "not-found"), /no longer in Jot/);
  assert.match(await refusal({ id: 7, done: true }, "not-found"), /no longer in Jot/);
  const clip = (await owner.post("/os/api/jot", { kind: "clip", text: "Another copied line" })).data;
  assert.match(await refusal({ id: clip.id, text: "Changed from the phone" }), /clipboard in your OS/);
  assert.match(await refusal({ id: clip.id, remove: true }), /clipboard in your OS/);
  const secret = (await owner.post("/os/api/jot", { kind: "task", text: "Sample sign-in value " + fakeKey })).data;
  for (const prior of [{}, { was: "Sample sign-in value [redacted]" }]) {
    assert.match(await refusal({ id: secret.id, text: "Sample sign-in value [redacted] and more", ...prior }), /hidden on the phone/);
  }
  assert.ok((await osItem(secret.id)).text.includes(fakeKey), "the covered words were not saved over the real ones");
  await edit({ id: secret.id, pinned: true });
  assert.match(await refusal({ id: secret.id, done: "yes" }), /Choose whether this is done/);

  assert.equal((await owner.put("/os/api/features", { jot: false })).status, 200);
  assert.equal((await call("jot.tick", { id: task.id, pinned: true })).error.kind, "off");
  assert.equal((await owner.put("/os/api/features", { jot: true })).status, 200);
});

const deletedLog = () => join(box.dir, "data", "app-line", "deleted-jots.json");
test("a save made from a stale phone editor keeps the OS text, even after Jot was listed again", async () => {
  const item = (await call("jot.add", { kind: "task", text: "Old wording from the editor" })).r.item;
  const listed = async () => (await list({ v: 2 })).items.find((row: any) => row.id === item.id).text;
  assert.equal(await listed(), item.text);
  assert.equal((await owner.patch("/os/api/jot/" + item.id, { text: "New wording saved on the OS" })).status, 200);
  assert.equal(await listed(), "New wording saved on the OS", "a refresh can race with an open editor");
  assert.match(await refusal({ id: item.id, text: "Edit based on the old wording", was: item.text, pinned: true }), /changed somewhere else/);
  assert.equal(await listed(), "New wording saved on the OS");
  assert.equal((await osItem(item.id)).text, "New wording saved on the OS");
  assert.equal((await osItem(item.id)).pinned, false);
  assert.match(await refusal({ id: item.id, was: await listed(), pinned: true }), /new words/);
  await edit({ id: item.id, text: "A rewrite from the phone", was: await listed() });
  assert.equal(await listed(), "A rewrite from the phone");
});

test("deleting a daily jot from the phone keeps every stored check for recovery", async () => {
  const item = (await call("jot.add", { kind: "dont-forget", text: "Turn the sign around" })).r.item;
  const checks = [45, 12, 1].map((back) => {
    const day = zoneDay(Date.now() - back * 86_400_000);
    return { day, doneAt: day + "T02:00:00.000Z" };
  });
  const db = new DatabaseSync(join(box.dir, "data", "jot.sqlite"));
  try {
    for (const check of checks) db.prepare("insert into checks (item_id, day, done_at) values (?, ?, ?)").run(item.id, check.day, check.doneAt);
  } finally { db.close(); }
  await edit({ id: item.id, remove: true });
  assert.equal(await osItem(item.id), undefined);
  const stored = JSON.parse(readFileSync(deletedLog(), "utf8")).find((entry: any) => entry.jot.id === item.id);
  assert.deepEqual(stored.checkHistory, checks);
});

test("deleting from a phone: only on remove: true, never a jot with pictures, and the whole jot is kept on the OS first", { timeout: 30_000 }, async () => {
  const note = (await owner.post("/os/api/jot", { kind: "note", text: "A sketch to throw away" })).data;
  const picture = await sharp({ create: { width: 20, height: 20, channels: 3, background: "#222222" } }).png().toBuffer();
  await owner.raw("POST", `/os/api/jot/${note.id}/files?name=sketch.png`, new Uint8Array(picture), { "content-type": "image/png" });
  const kept = (await osItem(note.id)).files[0].id, folder = join(box.dir, "data", "jot-files");
  assert.match(await refusal({ id: note.id, remove: false }), /Choose Delete/);
  assert.match(await refusal({ id: note.id, remove: "yes" }), /Choose Delete/);
  assert.match(await refusal({ id: note.id, remove: true, text: "Keep me" }), /by itself/);
  // its pictures could not be brought back, so a phone cannot delete it at all
  assert.equal(await refusal({ id: note.id, remove: true }), "This one has files. Delete it on your OS.");
  assert.ok(await osItem(note.id), "none of those deleted it");
  assert.ok(readdirSync(folder).some((name) => name.startsWith(kept)), "nor its picture");

  const task = (await owner.post("/os/api/jot", { kind: "remind", text: "Call Nadia about the print run", when: "tomorrow 9am", project: undefined })).data;
  const before = await osItem(task.id);
  await edit({ id: task.id, remove: true });
  assert.equal(await osItem(task.id), undefined);
  // the whole jot went into the OS's own private log first: its words, its kind, its time
  const log = JSON.parse(readFileSync(deletedLog(), "utf8")) as { at: string; device: string; jot: any }[];
  assert.deepEqual([log.at(-1)!.device, log.at(-1)!.jot.id, log.at(-1)!.jot.text, log.at(-1)!.jot.kind, log.at(-1)!.jot.dueAt], [device, task.id, before.text, "remind", before.dueAt]);
  assert.equal(statSync(deletedLog()).mode & 0o777, 0o600, "the owner's eyes only");
  assert.ok(Number.isFinite(Date.parse(log.at(-1)!.at)));
  assert.match(await refusal({ id: task.id, remove: true }, "not-found"), /no longer in Jot/);
  assert.equal((await call("dontForget.tick", { id: task.id, done: true })).ok, false);
  // nothing of the log ever reaches a phone: not in a list, not in a search
  const listed = JSON.stringify([await list(), await list({ done: true }), (await call("search", { q: "print run" })).r]);
  assert.doesNotMatch(listed, /Call Nadia about the print run/);
});

test("a reminder's time must still be ahead of now, to the second", { timeout: 30_000 }, async () => {
  const soon = new Date(Date.now() + 2 * 3600_000).toISOString();
  const task = (await call("jot.add", { kind: "task", text: "Send the Millbrook quote" })).r.item;
  await edit({ id: task.id, kind: "remind", when: soon });
  // Jot's own check lets a minute of slack through; from the phone that would go out at once
  for (const ago of [30_000, 1000]) assert.match(await refusal({ id: task.id, when: new Date(Date.now() - ago).toISOString() }), /already passed/);
  const other = (await call("jot.add", { kind: "task", text: "Call the sign shop" })).r.item;
  assert.match(await refusal({ id: other.id, kind: "remind", when: new Date(Date.now() - 30_000).toISOString() }), /already passed/);
  assert.equal((await osItem(other.id)).kind, "task");
  const kept = await osItem(task.id);
  assert.deepEqual([kept.dueAt, kept.remind.status], [soon, "scheduled"], "a refused time leaves the reminder as it was");
});

test("a don't-forget keeps a clock time as given: 00:00 is the start of the day", { timeout: 30_000 }, async () => {
  const item = (await call("jot.add", { kind: "dont-forget", text: "Check the back door" })).r.item;
  const time = async () => (await osItem(item.id)).daily.time;
  await edit({ id: item.id, when: "00:00" });
  assert.equal(await time(), "00:00");
  await edit({ id: item.id, when: "13:05" });
  assert.equal(await time(), "13:05");
  await edit({ id: item.id, when: "by midnight" });
  assert.equal(await time(), "23:59", "the words \"by midnight\" still mean the end of the day");
  await edit({ id: item.id, when: "by 7" });
  assert.equal(await time(), "07:00");
});

test("a picture's ref opens only on the phone it was given to", { timeout: 30_000 }, async () => {
  const note = (await owner.post("/os/api/jot", { kind: "note", text: "Awning colour swatch" })).data;
  const picture = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#3366aa" } }).png().toBuffer();
  assert.equal((await owner.raw("POST", `/os/api/jot/${note.id}/files?name=swatch.png`, new Uint8Array(picture), { "content-type": "image/png" })).status, 200);
  const mine = (await list()).items.find((item: any) => item.id === note.id).files[0].ref;
  // the OS makes a new pairing code only a moment after the last one
  let issued = (await owner.post(API + "/pair")).data;
  for (let tries = 0; !issued.pairing && tries < 40; tries++) { await new Promise((done) => setTimeout(done, 100)); issued = (await owner.post(API + "/pair")).data; }
  const otherKey = key();
  const paired = await peer.frame({ pair: { code: issued.pairing.code, deviceKey: otherKey, deviceName: "Second test phone", platform: "android" }, verifiedKey: otherKey });
  const other = paired.paired.deviceId;
  assert.equal((await owner.post(API + "/waiting/" + other, { action: "approve", check: paired.paired.check })).status, 200);
  assert.equal((await peer.call(other, "boot", { protocol: 0, platform: "android", app: "sample" })).ok, true);
  const refused = await peer.call(other, "files.open", { ref: mine });
  assert.deepEqual([refused.ok, refused.error.kind], [false, "not-found"], "the first phone's ref is no use to the second");
  const theirs = (await peer.call(other, "jot.list", {})).r.items.find((item: any) => item.id === note.id).files[0].ref;
  assert.notEqual(theirs, mine);
  assert.equal((await peer.call(other, "files.open", { ref: theirs })).r.view.as, "media");
  assert.equal((await call("files.open", { ref: theirs })).error.kind, "not-found");
  assert.equal((await call("files.open", { ref: mine })).r.view.as, "media", "and it still opens where it belongs");
});

test("a long finished list comes in parts: each fits the line, 200 jots at most, newest first, nothing twice or missed", { timeout: 180_000 }, async () => {
  const before = ids((await list({ done: true })).items);
  const finish = async (text: string) => { const item = (await call("jot.add", { kind: "task", text })).r.item; await edit({ id: item.id, done: true }); return item.id as string; };
  const long: string[] = [], short: string[] = [];
  for (let i = 0; i < 26; i++) long.push(await finish(`Site walk notes ${i} `.padEnd(20_000, "x")));
  // 26 tasks of 20,000 characters are more than one answer may carry (`parts` checks each answer's size)
  let got = await parts({ done: true });
  assert.ok(got.length > 1);
  assert.deepEqual(ids(got.flatMap((part) => part.items)), [...long].reverse().concat(before));
  for (let i = 0; i < 205; i++) short.push(await finish(`Menu board ${i}`));
  got = await parts({ done: true });
  assert.deepEqual(got.map((part) => part.edits), got.map(() => true));
  assert.deepEqual([got[0].items.length, typeof got[0].next, got.at(-1).next], [200, "string", null], "the build on phones now reads the first part and stops there");
  assert.ok(got.every((part) => part.items.length > 0 && part.items.length <= 200));
  assert.deepEqual(ids(got.flatMap((part) => part.items)), [...short].reverse().concat([...long].reverse(), before), "more than 200 finished tasks, across the parts");
  // asking for a part again (the answer was lost on the way) gives the same part
  assert.deepEqual(ids((await call("jot.list", { v: 2, done: true, cursor: got[0].next })).r.items), ids(got[1].items));
  for (const cursor of ["not-a-cursor", 7, got[0].next + "0000"]) {
    const res = await call("jot.list", { v: 2, done: true, cursor });
    assert.deepEqual([res.ok, res.error.kind], [false, "failed"], String(cursor));
    assert.match(res.error.say, /out of date/);
  }
  assert.equal((await call("jot.list", { v: 2, cursor: got[0].next })).error.kind, "failed", "a place in the finished list is no place in the open one");
});

test("the parts of a list keep their order while jots are added, pinned, ticked, rewritten and deleted in between", { timeout: 180_000 }, async () => {
  const made: string[] = [];
  for (let i = 0; i < 210; i++) made.push((await call("jot.add", { kind: "task", text: `Stock check ${i}` })).r.item.id);
  const start = ids((await list()).items);
  const first = (await call("jot.list", { v: 2 })).r;
  assert.deepEqual(ids(first.items), start.slice(0, 200));
  const waiting = start.slice(200).filter((id) => made.includes(id));
  assert.ok(waiting.length >= 5, "some of the new tasks are still to come");
  const [pinned, ticked, deleted, rewritten] = waiting;
  const added = (await call("jot.add", { kind: "task", text: "Came in between the two asks" })).r.item.id;
  await edit({ id: pinned, pinned: true });
  await edit({ id: first.items[3].id, pinned: true });
  await edit({ id: ticked, done: true });
  await edit({ id: deleted, remove: true });
  assert.equal((await owner.patch("/os/api/jot/" + rewritten, { text: "Stock check, counted twice" })).status, 200);
  const rest: any[] = [];
  for (let cursor = first.next; cursor; ) { const part = (await call("jot.list", { v: 2, cursor })).r; rest.push(...part.items); cursor = part.next; }
  assert.deepEqual(ids(first.items).concat(ids(rest)), start.filter((id) => id !== ticked && id !== deleted), "none twice, none missed, in the order the first part began");
  assert.equal(rest.find((item) => item.id === pinned).pinned, true, "each jot is sent as it is now");
  assert.equal(rest.find((item) => item.id === rewritten).text, "Stock check, counted twice");
  const fresh = ids((await list()).items);
  assert.ok(fresh.includes(added) && !fresh.includes(ticked) && !fresh.includes(deleted), "a new ask from the top has the list as it is now");
  assert.ok(fresh.slice(0, 3).includes(pinned), "what is pinned now leads the new list");
  await edit({ id: pinned, pinned: false });
  await edit({ id: first.items[3].id, pinned: false });
});

const needs = async (v?: number) => (await call("today.get", v === undefined ? {} : { v })).r.needs as any[];

test("an approval comes in pieces: the exact command, the why, when it stops waiting; one that can't be read here says where", { timeout: 30_000 }, async () => {
  const all = await needs();
  const need = (row: Row) => all.find((item) => item.id === "approval:" + row.id);
  const whole = need(R.whole);
  assert.deepEqual([whole.kind, whole.title, whole.yes, whole.no, whole.here], ["approval", "Restart the sample site", "Allow once", "Decline", true]);
  assert.equal(whole.exact, COMMAND);
  assert.equal(whole.why, "Piper wants the new price list loaded\nImpact: service availability");
  assert.equal(whole.expires, new Date(Math.round(R.whole.expires * 1000)).toISOString());
  assert.ok(whole.detail.includes(COMMAND), "an older phone build still reads the whole request in detail");
  assert.ok(!("more" in whole) && !("where" in whole), "no other choices: the OS offers only once and deny");
  assert.deepEqual([whole.files, whole.mustOpen], [[], []]);

  const older = need(R.older);
  assert.deepEqual([older.here, older.yes, "exact" in older, "why" in older], [true, "Allow once", false, false], "a command that may have more lines is never shown as the exact one");
  assert.ok(older.detail.includes("systemctl --user stop sample-printer\nsystemctl --user start sample-printer"), "the card falls back to the whole text");
  // the command is `exact` only when one text gives all of it and shows where it ends, and no other text says otherwise
  const mixed = need(R.mixed), gap = need(R.gap), lines = need(R.lines);
  assert.deepEqual([mixed.here, "exact" in mixed, "why" in mixed], [true, false, false], "a first line is not offered as the command when a second line follows it elsewhere");
  assert.ok(mixed.detail.includes("echo one\necho two"));
  assert.deepEqual([gap.here, "exact" in gap], [true, false], "an empty line inside the command leaves the rest of it behind");
  assert.ok(gap.detail.includes("echo two"));
  assert.equal(lines.exact, "echo one\necho two", "every line of a command that is whole");

  const link = need(R.link);
  // a link or a named file is read on the phone as it is on the OS, and answered there (the owner, 2026-12-09)
  assert.deepEqual([link.here, link.yes, link.no, "where" in link], [true, "Allow once", "Decline", false]);
  assert.equal(link.exact, "curl -fsS https://sample.example/hook");
  assert.ok(link.detail.includes("curl -fsS https://sample.example/hook"), "the whole request, link and all");
  assert.equal(link.why, whole.why);
  const cut = need(R.cut);
  assert.equal(cut.here, false);
  const modern = await needs(2);
  assert.equal(modern.find((item) => item.id === "approval:" + R.cut.id).detail, "");
  const doc = modern.find((item) => item.id === "approval:" + R.doc.id);
  assert.deepEqual([doc.here, doc.yes, doc.files, doc.mustOpen], [true, "Allow once", [], []]);
  assert.ok(doc.detail.includes("print quote.docx"));
  // only one the phone could not show whole is still answered on the OS
  assert.equal((await call("needs.answer", { id: "approval:" + R.cut.id, answer: "yes" })).error.kind, "failed");
  assert.match(cut.where, /cut short/);
  assert.ok(!("exact" in cut) && !("why" in cut) && !JSON.stringify(cut).includes("systemctl"));
});

test("a yes is still only taken for a request this phone was shown whole", { timeout: 30_000 }, async () => {
  const id = (row: Row) => "approval:" + row.id;
  const answer = (row: Row, value: unknown) => call("needs.answer", { id: id(row), answer: value });
  await needs();
  // not shown whole here (cut short): yes is refused whatever the phone sends, and the request is untouched
  for (const row of [R.cut]) {
    const res = await answer(row, "yes");
    assert.deepEqual([res.ok, res.error.kind], [false, "failed"]);
    assert.match(res.error.say, /Review this request in Approvals in your OS/);
    assert.equal(stored(row.id).status, "pending");
  }
  // shown, then changed underneath: the stamp no longer matches
  const d = db();
  d.prepare("update routing_requests set details = ? where id = ?").run(details("systemctl --user stop sample-queue"), R.changed.id);
  d.close();
  assert.equal((await answer(R.changed, "yes")).ok, false);
  assert.equal(stored(R.changed.id).status, "pending");
  // a made-up extra choice is not a yes
  const other = await answer(R.whole, { choice: "always" });
  assert.match(other.error.say, /Choose Allow once or Decline/);
  assert.equal(stored(R.whole.id).status, "pending");
  // a new connection has been shown nothing yet: yes refused, no still works (the local line takes one connection at a time)
  const closed = once(peer.ws, "close");
  peer.ws.terminate();
  await closed;
  for (let tries = 0; ; tries++) {
    try { peer = await connect(join(box.dir, "data", "app-line", "sockets", "os.sock")); break; }
    catch (error) { if (tries > 40) throw error; await new Promise((done) => setTimeout(done, 50)); }
  }
  assert.equal((await call("boot", { protocol: 0, platform: "ios", app: "sample" })).ok, true);
  const unseen = await answer(R.later, "yes");
  assert.deepEqual([unseen.ok, unseen.error.kind], [false, "failed"]);
  assert.equal(stored(R.later.id).status, "pending");
  assert.deepEqual((await answer(R.later, "no")).r, {});
  assert.deepEqual({ ...stored(R.later.id) }, { status: "denied", resolver: "os" });
  assert.equal((await answer(R.whole, "yes")).ok, false, "not this one either, until Today is read again");
  // shown whole and unchanged: the yes goes through the plugin's own decide, and the answer is exactly {}
  await needs();
  assert.deepEqual((await answer(R.whole, "yes")).r, {});
  assert.deepEqual({ ...stored(R.whole.id) }, { status: "approved", resolver: "os" });
  assert.deepEqual((await answer(R.link, "no")).r, {});
  assert.equal(stored(R.link.id).status, "denied");
});

test("a question is its one line, the rest, and room for the owner's own words; a go ask says where when it can't be read here", { timeout: 30_000 }, async () => {
  const asked = await agent("/os/api/agent/asks", { kind: "question", title: "Which paint sample for the Harbor Street Bakery sign?",
    detail: "Blue matches the awning.\n\nGreen matches the menu boards. My guess is blue.", choices: ["Blue", "Green"] }, SCOUT_KEY);
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  const bare = await agent("/os/api/agent/asks", { kind: "question", title: "Is Friday still good for the site walk?" }, SCOUT_KEY);
  const go = await agent("/os/api/agent/asks", { kind: "go", title: "Restart the sample mailer", detail: "Runs systemctl --user restart sample-mailer. Undo: start it again." }, SCOUT_KEY);
  const files = await agent("/os/api/agent/asks", { kind: "go", title: "Publish the flyer", detail: "Uses ~/Projects/sample/flyer.pdf as approved." }, SCOUT_KEY);
  const titled = await agent("/os/api/agent/asks", { kind: "go", title: "Review quote.pdf", detail: "Please approve" }, SCOUT_KEY);
  const all = await needs(2), need = (ask: any) => all.find((item) => item.id === "ask:" + ask.data.id);

  const question = need(asked);
  assert.deepEqual([question.kind, question.title, question.free], ["question", "Which paint sample for the Harbor Street Bakery sign?", true]);
  assert.equal(question.detail, "Blue matches the awning.\n\nGreen matches the menu boards. My guess is blue.");
  assert.deepEqual(question.choices, [{ id: "0", label: "Blue" }, { id: "1", label: "Green" }]);
  assert.ok(!question.title.includes("\n"));
  const plain = need(bare);
  assert.deepEqual([plain.title, plain.free, "detail" in plain, plain.choices], ["Is Friday still good for the site walk?", true, false, []]);

  const here = need(go), elsewhere = need(files);
  assert.deepEqual([here.kind, here.here, here.yes, here.no, "where" in here], ["approval", true, "Go", "Not now", false]);
  assert.match(here.detail, /systemctl --user restart sample-mailer/);
  // a named file or a link no longer sends the owner to the OS: the request is read whole here, and answered here
  assert.deepEqual([elsewhere.here, elsewhere.yes, "where" in elsewhere], [true, "Go", false]);
  assert.equal(elsewhere.detail, "Uses ~/Projects/sample/flyer.pdf as approved.");
  const named = need(titled);
  assert.deepEqual([named.title, named.detail, named.here, named.yes], ["Review quote.pdf", "Please approve", true, "Go"]);
  assert.deepEqual((await call("needs.answer", { id: elsewhere.id, answer: "no" })).r, {});
  assert.deepEqual((await call("needs.answer", { id: named.id, answer: "no" })).r, {});

  assert.deepEqual((await call("needs.answer", { id: question.id, answer: { say: "Blue, and keep the green for the door." } })).r, {});
  assert.deepEqual((await call("needs.answer", { id: plain.id, answer: "no" })).r, {});
  const recent = (await owner.get("/os/api/asks")).data.recent;
  assert.equal(recent.find((ask: any) => ask.id === asked.data.id).answer, "Blue, and keep the green for the door.");
  assert.equal(recent.find((ask: any) => ask.id === bare.data.id).answer, "not now");
});

test("a go ask is covered as one text too: a value under its label never reaches the phone", { timeout: 30_000 }, async () => {
  // made-up digits under a label in the one line: neither half looks private alone, the two together do
  const split = await agent("/os/api/agent/asks", { kind: "go", title: "Password:", detail: "246813579" }, SCOUT_KEY);
  const plain = await agent("/os/api/agent/asks", { kind: "go", title: "Clear the sample print queue", detail: "It has been stuck since 9:00 AM." }, SCOUT_KEY);
  assert.deepEqual([split.status, plain.status], [200, 200]);
  const need = async (ask: any, v?: number) => (await needs(v)).find((item) => item.id === "ask:" + ask.data.id);
  for (const v of [undefined, 2]) {
    const covered = await need(split, v);
    assert.ok(!JSON.stringify(covered).includes("246813579"), `v ${v}: the digits stay on the OS`);
    // covered, the pieces can no longer be told apart for certain: the card's one line says only that a step waits,
    // and the rest is the whole text with the value covered, answered here like any other
    assert.deepEqual([covered.title, covered.here, covered.yes, "where" in covered], ["A step is waiting for your go", true, "Go", false], `v ${v}`);
    assert.match(covered.detail, /^Password:/, `v ${v}: the label is read, the value under it is not`);
    const whole = await need(plain, v);
    assert.deepEqual([whole.title, whole.detail, whole.here, whole.yes], ["Clear the sample print queue", "It has been stuck since 9:00 AM.", true, "Go"], `v ${v}: nothing covered, the pieces as before`);
  }
  for (const ask of [split, plain]) assert.deepEqual((await call("needs.answer", { id: "ask:" + ask.data.id, answer: "no" })).r, {});
});

test("a question is covered as one text before it is split, and only an app that asks for the pieces gets them", { timeout: 30_000 }, async () => {
  const whole = "Which tile for the Harbor Street Bakery counter?\n\nWhite is in stock.\n\nGrey takes two weeks.";
  const asked = await agent("/os/api/agent/asks", { kind: "question", title: "Which tile for the Harbor Street Bakery counter?", detail: "White is in stock.\n\nGrey takes two weeks." }, SCOUT_KEY);
  // made-up digits under a label: neither half looks private alone, the two together do
  const split = await agent("/os/api/agent/asks", { kind: "question", title: "Passcode:", detail: "123456789" }, SCOUT_KEY);
  assert.deepEqual([asked.status, split.status], [200, 200]);
  const need = async (ask: any, v?: number) => (await needs(v)).find((item) => item.id === "ask:" + ask.data.id);
  for (const v of [undefined, 1, 2, 3]) {
    const covered = await need(split, v);
    assert.ok(!JSON.stringify(covered).includes("123456789"), `v ${v}: the digits stay on the OS`);
    assert.deepEqual([covered.title, "detail" in covered, covered.free], ["Passcode:\n\n[redacted]", false, true], `v ${v}: a question that was covered stays in one piece`);
  }
  // the build on phones now draws only the title, so it gets the whole question there, as before
  for (const v of [undefined, 1]) {
    const old = await need(asked, v);
    assert.deepEqual([old.title, "detail" in old, old.free], [whole, false, true], `v ${v}`);
  }
  for (const v of [2, 3]) {
    const pieces = await need(asked, v);
    assert.deepEqual([pieces.title, pieces.detail, pieces.free], ["Which tile for the Harbor Street Bakery counter?", "White is in stock.\n\nGrey takes two weeks.", true], `v ${v}`);
  }
  for (const ask of [asked, split]) assert.deepEqual((await call("needs.answer", { id: "ask:" + ask.data.id, answer: "no" })).r, {});
});

test("the build on phones now sends no `v`: it gets the whole list in ONE answer, as before, and never a `next`", { timeout: 180_000 }, async () => {
  // more than one part's worth of short jots (a part is 200)
  const had = (await owner.get("/os/api/jot")).data.items.filter((item: any) => item.kind !== "clip").length;
  for (let i = had; i < 230; i++) await owner.post("/os/api/jot", { kind: "task", text: `Short task ${i}` });
  const os = (await owner.get("/os/api/jot")).data.items.filter((item: any) => item.kind !== "clip");
  assert.ok(os.length > 201 && os.length <= 500, String(os.length));
  const old = await call("jot.list", {});
  assert.equal(old.ok, true);
  assert.deepEqual(ids(old.r.items), ids(os), "every jot, in the OS's own order: none is lost after the 200th");
  assert.ok(!("next" in old.r), "an app that never asks for more is not told there is more");
  assert.ok(bytes(old) < 500_000);
  // the app that follows parts gets the same jots, in parts
  const two = await parts();
  assert.ok(two.length > 1 && two[0].items.length === 200);
  assert.deepEqual(ids(two.flatMap((part) => part.items)), ids(os));
  const jotArea = (await call("os.areas")).r.areas.find((area: { id: string }) => area.id === "jot");
  assert.equal(jotArea.fact, `${os.length} jots`);
  assert.equal(jotArea.note, jotArea.fact);
  // a list too heavy for one answer is cut only as far as it must be: it still fits the line, and it is still an answer
  const heavy: string[] = [];
  for (let i = 0; i < 26; i++) heavy.push((await owner.post("/os/api/jot", { kind: "task", text: `Heavy notes ${i} `.padEnd(20_000, "y") })).data.id);
  const cut = await call("jot.list", {});
  assert.equal(cut.ok, true);
  assert.ok(bytes(cut) > 480_000 && bytes(cut) < 500_000, `${bytes(cut)} bytes: as much as fits under the line limit`);
  assert.ok(!("next" in cut.r));
  assert.deepEqual(ids(cut.r.items), ids((await owner.get("/os/api/jot")).data.items.filter((item: any) => item.kind !== "clip")).slice(0, cut.r.items.length), "the same order, from the top");
  assert.equal((await call("jot.list", { cursor: two[0].next })).error.kind, "failed", "and it has no parts to ask for");
  for (const id of heavy) await owner.del("/os/api/jot/" + id);
});

test("a legacy Jot list uses the last byte available in its actual JSON answer", async () => {
  const made: string[] = [];
  try {
    for (let i = 0; i < 28; i++) {
      const body = i % 2 ? "é" : "A";
      made.push((await owner.post("/os/api/jot", { kind: "task", text: `Sample ${i} `.padEnd(20_000, body) })).data.id);
    }
    const list = (await parts()).flatMap((part) => part.items);
    const legacy = await call("jot.list", {});
    assert.equal(legacy.ok, true);
    const wireSize = (items: unknown[]) => bytes({ device, res: { ...legacy, r: { items, edits: true } } });
    assert.ok(wireSize(legacy.r.items) <= 500_000);
    assert.ok(wireSize(list.slice(0, legacy.r.items.length + 1)) > 500_000, "the next item would not fit");
    assert.deepEqual(ids(legacy.r.items), ids(list.slice(0, legacy.r.items.length)));
    assert.ok(!("next" in legacy.r));
  } finally {
    for (const id of made) await owner.del("/os/api/jot/" + id);
  }
});

test("short open jots still fit a legacy reply after the 2,000th row", async () => {
  const db = new DatabaseSync(join(box.dir, "data", "jot.sqlite"));
  const at = new Date(Date.now() + 1000).toISOString();
  try {
    db.exec("begin");
    const put = db.prepare("insert into items (id, kind, text, created_at, updated_at) values (?, ?, 'a', ?, ?)");
    for (let i = 0; i < 2005; i++) put.run(`short-${i}`, "note", at, at);
    for (let i = 0; i < 12; i++) put.run(`clip-${i}`, "clip", at, at);
    db.exec("commit");
    const legacy = await call("jot.list", {});
    assert.equal(legacy.ok, true);
    assert.equal(ids(legacy.r.items).filter((id) => id.startsWith("short-")).length, 2005);
    assert.ok(ids(legacy.r.items).every((id) => !id.startsWith("clip-")));
    assert.ok(bytes({ device, res: legacy }) <= 500_000);
  } finally {
    db.exec("delete from items where id like 'short-%' or id like 'clip-%'");
    db.close();
  }
});

test("a jot is added once per key, only under a project this OS has, and a reminder takes an exact time", { timeout: 30_000 }, async () => {
  const count = async () => (await owner.get("/os/api/jot")).data.items.length;
  const before = await count(), key = "save-" + "a1b2c3d4".repeat(3);
  const first = await call("jot.add", { kind: "task", text: "Same key, sent twice", key });
  const again = await call("jot.add", { kind: "task", text: "Same key, sent twice", key });
  assert.deepEqual([first.ok, again.ok, again.r.item.id, again.r.say], [true, true, first.r.item.id, "Saved in Jot."]);
  assert.equal(await count(), before + 1, "the second Save made no second jot");
  assert.notEqual((await call("jot.add", { kind: "task", text: "Same key, sent twice", key: key + "-other" })).r.item.id, first.r.item.id, "another key is another jot");
  assert.notEqual((await call("jot.add", { kind: "task", text: "No key at all" })).r.item.id, (await call("jot.add", { kind: "task", text: "No key at all" })).r.item.id);
  for (const bad of [7, "short", "x".repeat(200), "has spaces in it!"]) assert.equal((await call("jot.add", { kind: "task", text: "A bad key", key: bad })).error.kind, "failed", String(bad));

  const made = await count();
  const lost = await call("jot.add", { kind: "task", text: "For a project that is not there", project: "no-such-project" });
  assert.deepEqual([lost.ok, lost.error.kind], [false, "not-found"]);
  assert.match(lost.error.say, /no longer on your OS/);
  assert.equal(await count(), made);

  const at = new Date(Date.now() + 26.5 * 3_600_000).toISOString();
  const exact = await call("jot.add", { kind: "remind", text: "Pick up the flyers", when: at, key: key + "-reminder" });
  assert.deepEqual([exact.ok, exact.r.item.kind, exact.r.item.when], [true, "remind", at]);
  const retry = await call("jot.add", { kind: "remind", text: "Pick up the flyers",
    when: new Date(Date.now() - 60_000).toISOString(), key: key + "-reminder" });
  assert.ok(retry.ok, "a saved reminder is returned before trying to schedule its time again");
  assert.equal(retry.r.item.id, exact.r.item.id);
  assert.equal((await call("jot.add", { kind: "remind", text: "Pick up the flyers", when: "in 45 min" })).ok, true, "words still work");
  const unclear = await call("jot.add", { kind: "remind", text: "Pick up the flyers", when: "some day maybe" });
  assert.deepEqual([unclear.error.kind, unclear.error.say], ["failed", "That time wasn't clear. Try \"tomorrow 9am\" or \"in 1 hour\"."]);
  assert.match((await call("jot.add", { kind: "remind", text: "Pick up the flyers", when: new Date(Date.now() - 60_000).toISOString() })).error.say, /already passed/);
  assert.match((await call("jot.add", { kind: "remind", text: "Pick up the flyers" })).error.say, /Pick a time/);
});

test("one phone deletes 20 jots an hour at most; the next is refused in plain words and stays", { timeout: 60_000 }, async () => {
  const made: string[] = [];
  for (let i = 0; i < 21; i++) made.push((await owner.post("/os/api/jot", { kind: "task", text: `Throwaway task ${i}` })).data.id);
  const already = (JSON.parse(readFileSync(deletedLog(), "utf8")) as { device: string }[]).filter((entry) => entry.device === device).length;
  let done = 0;
  for (const id of made) {
    const res = await call("jot.tick", { id, remove: true });
    if (res.ok) { done++; continue; }
    assert.deepEqual([res.error.kind, res.error.say], ["busy", "That is a lot of deleting from one phone. Do the rest on your OS, or try again in an hour."]);
    assert.ok(await osItem(id), "the one over the limit is still there");
  }
  assert.equal(done + already, 20);
});

