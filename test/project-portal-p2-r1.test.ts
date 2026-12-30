// Share Portal Phase 2, review round 1 (2026-12-11): who may see a pinned note and its voice note (R-A), a voice note
// belongs to its note (R-B), Billing needs a fresh unlocked yes each time its audience widens (R-C), and the backend rows
// that came with them: a stale Billing edit, real audio only (ffprobe), the Tasks switch, a transcript's keys taken out,
// the card's rounding, a stored pin that doesn't hold up, the voice note's byte ranges, and a note with no spot.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const OS = "os.harbor.test", SHARE = "projects.harbor.test";
const LIVE_HOST = "shop.harbor-live.test";
const PIN = "harbor-4821";
const STUDIO = resolve(import.meta.dirname, "fixtures/document-studio-test.html");
const VOICE = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures/voice", name));
const FAKE_WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(4000, 3)]);
const KEY_WORDS = `Call me back. My key is bwp_${"a1".repeat(16)} and the code is bwos-project:v1:eyJ1cmwiOiJodHRwczovL3gifQ`;

let box: Box, srv: ChildProcess, project = "", api = "", harbor = "", sharePath = "", robin = "", bridgeKey = "";
let whisper: Server, financeCookie = "";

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
const owner = (path: string, opts: { method?: string; body?: unknown; key?: string; headers?: Record<string, string> } = {}) => raw(path, OS, {
  method: opts.method, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  headers: {
    ...(opts.key ? { authorization: `Bearer ${opts.key}` } : { cookie: `bwos=${TOKEN}${financeCookie ? `; ${financeCookie}` : ""}` }),
    ...(opts.body === undefined ? {} : { "content-type": "application/json", origin: `https://${OS}` }), ...opts.headers,
  },
});
const json = (a: Answer) => JSON.parse(a.text);
const markup = (html: string) => html.slice(html.indexOf("</style>"));
function ok(a: Answer) { assert.equal(a.status, 200, a.text.slice(0, 300)); return json(a); }
const share = (path: string, cookie = "", opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}) =>
  raw(sharePath + path, SHARE, { ...opts, headers: { ...(cookie && { cookie }), ...opts.headers } });
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const postPin = (fields: Record<string, string>, cookie: string) => share("/pins", cookie, {
  method: "POST", body: form(fields), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" },
});
async function signIn(name: string, pin = PIN) {
  const r = await share("/sign-in", "", { method: "POST", body: form({ name, pin }), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return String(r.headers["set-cookie"]?.[0] ?? "").split(";")[0];
}
const B = "----bwos-r1-test";
const voicePost = (fields: Record<string, string>, name: string, data: Buffer, cookie: string) => {
  const parts = Object.entries(fields).map(([k, v]) => `--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("");
  const body = Buffer.concat([Buffer.from(`${parts}--${B}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`), data, Buffer.from(`\r\n--${B}--\r\n`)]);
  return share("/pins", cookie, { method: "POST", body, headers: { "content-type": `multipart/form-data; boundary=${B}`, "sec-fetch-site": "same-origin" } });
};
const bridge = (path: string, method = "GET") => raw(`/os/api/bridge/v1${path}`, OS, { method, headers: { authorization: `Bearer ${bridgeKey}` } });
const inbox = () => join(harbor, "Shared", "Inbox");
const inboxNames = () => (existsSync(inbox()) ? readdirSync(inbox()) : []);
const voiceStore = () => join(box.dir, "data", "project-voice");
const voiceFiles = () => (existsSync(voiceStore()) ? readdirSync(voiceStore()).flatMap((d) => readdirSync(join(voiceStore(), d)).map((n) => join(voiceStore(), d, n))) : []);
const collab = async () => ok(await owner(`${api}/collab`));
async function until<T>(check: () => Promise<T | undefined | null | false>, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); }
  assert.fail(`timed out waiting for ${what}`);
}
const lockFinance = async () => {
  const h = { cookie: `bwos=${TOKEN}${financeCookie ? `; ${financeCookie}` : ""}`, "content-type": "application/json", origin: `https://${OS}` };
  if (!json(await raw("/os/api/finance/lock", OS, { headers: h })).set) ok(await raw("/os/api/finance/lock/set", OS, { method: "POST", body: JSON.stringify({ pin: "4821" }), headers: h }));
  await raw("/os/api/finance/lock/lock", OS, { method: "POST", body: "{}", headers: h });
  financeCookie = "";
};
const unlockFinance = async () => {
  const r = await raw("/os/api/finance/lock/unlock", OS, { method: "POST", body: JSON.stringify({ pin: "4821" }),
    headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: `https://${OS}` } });
  ok(r);
  financeCookie = String([r.headers["set-cookie"] ?? []].flat()[0] ?? "").split(";")[0];
};
function invoice(id: string, number: string, data: unknown) {
  const db = new DatabaseSync(join(box.dir, "finance.sqlite")), at = new Date().toISOString();
  db.prepare("insert into business_invoices (id, client_name, invoice_number, amount, status, issued_date, due_date, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)")
    .run(id, "Harbor Street Bakery", number, "0.25", "sent", "2026-12-01", "2099-01-01", "", at, at);
  db.prepare("insert into bwos_document_data (ref_id, kind, data, revision, updated_at) values (?,?,?,?,?)").run(id, "invoice", JSON.stringify(data), 1, at);
  db.close();
}

before(async () => {
  whisper = createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ success: true, text: KEY_WORDS })); });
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
    c.finance = { ...c.finance, documentStudio: STUDIO };
  });
  srv = await start(box, { BWOS_WHISPER_URL: `http://127.0.0.1:${(whisper.address() as { port: number }).port}`, BWOS_TEST_PUBLIC_HOSTS: LIVE_HOST });
  project = json(await owner("/os/api/projects")).projects.find((p: any) => p.name === "Harbor Street Bakery").id;
  api = `/os/api/projects/${project}`;
  const live = ok(await owner(`${api}/links`, { method: "POST", body: { title: "Harbor shop", url: `https://${LIVE_HOST}/menu` } }));
  ok(await owner(`${api}/links/${live.id}`, { method: "PATCH", body: { preview: true } }));
  sharePath = "/share/p/" + ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, pin: PIN, collaboratorEnabled: true } })).token;
  robin = await signIn("Robin");
  bridgeKey = ok(await owner(`${api}/bridge-keys`, { method: "POST", body: { label: "Avery", role: "collaborator" } })).key;
});
after(async () => {
  if (srv) await stop(srv);
  whisper?.close();
});
const liveId = async () => (await collab()).links.find((l: any) => l.title === "Harbor shop").id;

// ── Row 8: a voice note is real audio, checked before it's kept ──
test("row 8: only real audio goes in (one audio stream, no video, 95 s at most); the length is kept", async () => {
  const target = `url:${await liveId()}`;
  const fields = { target, viewport: "phone", x: "40", y: "40", body: "" };
  const before = inboxNames();
  for (const [name, data] of [["fake.webm", FAKE_WEBM], ["film.webm", VOICE("video.webm")], ["long.webm", VOICE("long.webm")]] as const) {
    const r = await voicePost(fields, name, data, robin);
    assert.equal(r.status, 415, `${name}: ${r.text.slice(0, 160)}`);
    assert.doesNotMatch(r.text, /ffprobe|Error:|\/tmp\//);
  }
  assert.deepEqual(inboxNames(), before, "nothing refused is kept");
  const sent = json(await voicePost(fields, "note.webm", VOICE("short.webm"), robin));
  assert.equal(sent.pin.audio, true);
  assert.equal(sent.pin.seconds, 2);
  const m4a = json(await voicePost(fields, "note.m4a", VOICE("short.m4a"), robin));
  assert.equal(m4a.pin.audio, true);
});

// ── Row 12: a transcript loses the OS's own keys and connect codes ──
test("row 12: a voice note's words never keep a project key or a connect code", async () => {
  const target = `url:${await liveId()}`;
  const sent = json(await voicePost({ target, viewport: "phone", x: "10", y: "10", body: "" }, "keys.webm", VOICE("short.webm"), robin));
  const done = await until(async () => {
    const p = ok(await owner(`${api}/pins?target=${encodeURIComponent(target)}`)).pins.find((x: any) => x.id === sent.pin.id);
    return p.transcriptStatus === "done" && p;
  }, "the words");
  assert.match(done.transcript, /^Call me back\./);
  assert.doesNotMatch(done.transcript, /bwp_[a-f0-9]{8}|bwos-project:v1:/);
});

// ── Row 16: a voice note's byte ranges follow the Builds contract ──
test("row 16: If-Range that doesn't match is the whole file; HEAD ignores Range; the owner's HEAD works", async () => {
  const target = `url:${await liveId()}`;
  const pin = ok(await share(`/pins?target=${encodeURIComponent(target)}`, robin)).pins.find((p: any) => p.audio);
  const audio = `/pins/${pin.id}/audio`;
  const whole = await share(audio, robin);
  assert.equal(whole.status, 200);
  const stale = await share(audio, robin, { headers: { range: "bytes=0-3", "if-range": '"not-this-file"' } });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.length, whole.body.length);
  const tagged = await share(audio, robin, { headers: { range: "bytes=0-3", "if-range": String(whole.headers.etag) } });
  assert.equal(tagged.status, 206);
  const head = await share(audio, robin, { method: "HEAD", headers: { range: "bytes=0-3" } });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers["content-length"]), whole.body.length);
  const mine = await owner(`${api}/pins/${pin.id}/audio`, { method: "HEAD" });
  assert.equal(mine.status, 200);
});

// ── L5: a note with no spot (a phone) ──
test("L5: a note with no spot is saved as Phone and listed with the others; every reader takes it", async () => {
  const target = `url:${await liveId()}`;
  const r = json(await postPin({ target, viewport: "phone", body: "The phone menu overlaps the logo" }, robin));
  assert.equal(r.pin.x, null);
  assert.equal(r.pin.y, null);
  assert.equal(r.pin.viewport, "phone");
  const mine = ok(await owner(`${api}/pins?target=${encodeURIComponent(target)}`));
  assert.ok(mine.pins.some((p: any) => p.id === r.pin.id && p.x === null));
  ok(await raw(`/os/api/agent/projects/${project}/handoff`, OS, { headers: { authorization: `Bearer ${AGENT_KEY}` } }));
  assert.equal((await share("", robin)).status, 200);
  // only one of the two: still refused
  assert.equal((await postPin({ target, viewport: "phone", x: "10", body: "half" }, robin)).status, 400);
});

// ── Row 9: the Tasks switch holds inside the pin write ──
test("row 9: a pin can't open a task while Tasks is off on the link", async () => {
  const target = `url:${await liveId()}`;
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showTasks: false } }));
  const tasks = (await collab()).tasks.length;
  const r = await postPin({ target, viewport: "desktop", x: "5", y: "5", body: "Add this", task: "1" }, robin);
  assert.equal(r.status, 400);
  assert.equal((await collab()).tasks.length, tasks);
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showTasks: true } }));
});

// ── Row 2 / R-A / R-B: who sees a pinned note and its voice note ──
test("R-A: a note on a page the link doesn't show now reaches nobody on the link; project keys get none of it", async () => {
  // a note on the site while its run is open, with a voice note and a task
  ok(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 24 } }));
  const inboxBefore = inboxNames();
  const site = json(await voicePost({ target: "site:harbor-site", viewport: "desktop", x: "20", y: "70", body: "SITE-SECRET-WORDS", task: "1" }, "site.webm", VOICE("short.webm"), robin));
  assert.equal(site.ok, true);
  // its recording lives in the OS's own store, never in the project's folders (review round 2, T6)
  assert.deepEqual(inboxNames(), inboxBefore);
  const voiceFile = `${site.pin.id}.weba`;
  assert.ok(voiceFiles().some((f) => f.endsWith(`/${voiceFile}`)));
  // the run stops: the note's target isn't on the link now
  ok(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", stop: true } }));
  const signed = markup((await share("", robin)).text);
  assert.doesNotMatch(signed, /SITE-SECRET-WORDS/, "the comment isn't on the main page");
  assert.doesNotMatch(signed, /harbor-site|Harbor Site/i, "the task names no page");
  assert.match(signed, /A pinned note on a page/);
  assert.notEqual((await share(`/pins/${site.pin.id}/audio`, robin)).status, 200, "the audio route checks the target");
  // locked page: the task names no page
  const locked = markup((await share("")).text);
  assert.doesNotMatch(locked, /A pinned note on Harbor|harbor-site/i);
  // voice files are never listed in Shared Files, nor served by the file routes
  assert.doesNotMatch(signed, /Voice note \d/);
  assert.equal((await share(`/files/${encodeURIComponent(`Shared/Inbox/${voiceFile}`)}`, robin)).status, 404);
  // project keys: no pin, no transcript, no name, no audio
  const comments = ok(await bridge("/comments")).comments;
  assert.ok(!comments.some((c: any) => c.pin || /SITE-SECRET-WORDS|Make the|phone menu/.test(c.body)), JSON.stringify(comments).slice(0, 300));
  const tasks = ok(await bridge("/tasks")).tasks;
  assert.ok(!JSON.stringify(tasks).includes("SITE-SECRET-WORDS"));
  assert.ok(!JSON.stringify(tasks).includes("Harbor Site"));
  const hand = JSON.stringify(ok(await bridge("/handoff")));
  assert.doesNotMatch(hand, /SITE-SECRET-WORDS|Call me back|pinned at|voice note|Voice note \d/);
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/activity"))), /pinned a/);
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/files"))), /Voice note \d/);
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/project"))), /SITE-SECRET-WORDS|Voice note \d/);
  assert.equal((await bridge(`/files/${encodeURIComponent(`Shared/Inbox/${voiceFile}`)}`)).status, 404);
  // the owner's crew still see everything
  const crew = JSON.stringify(ok(await raw(`/os/api/agent/projects/${project}/handoff`, OS, { headers: { authorization: `Bearer ${AGENT_KEY}` } })));
  assert.match(crew, /SITE-SECRET-WORDS/);
  // the owner's export: none of it
  assert.doesNotMatch(JSON.stringify(ok(await owner(`${api}/share-bundle`))), /SITE-SECRET-WORDS|Harbor Site/);
});

test("R-B: deleting the note deletes its voice note, exactly that file", async () => {
  const target = `url:${await liveId()}`;
  const before = voiceFiles();
  const sent = json(await voicePost({ target, viewport: "phone", x: "50", y: "50", body: "Gone soon" }, "gone.webm", VOICE("short.webm"), robin));
  const other = json(await voicePost({ target, viewport: "phone", x: "51", y: "51", body: "Stays" }, "stays.webm", VOICE("short.webm"), robin));
  const added = voiceFiles().filter((n) => !before.includes(n));
  assert.equal(added.length, 2);
  ok(await owner(`${api}/comments/${sent.pin.id}`, { method: "DELETE" }));
  assert.ok(!voiceFiles().some((f) => f.endsWith(`/${sent.pin.id}.weba`)), "its file went with it");
  assert.ok(voiceFiles().some((f) => f.endsWith(`/${other.pin.id}.weba`)), "the other note's stays");
});

// ── Row 15 / T4: a stored pin that doesn't hold up stays a private note ──
test("row 15 / T4: a stored pin with no target id breaks no reader and stays private", async () => {
  // (no voice note's words still on their way: their save would land on top of this edit)
  await until(async () => !(await collab()).comments.some((c: any) => c.pin?.transcriptStatus === "pending"), "the words to settle");
  const file = join(box.dir, "data", "project-collab.json");
  const store = JSON.parse(readFileSync(file, "utf8"));
  const scope = store.scopes.find((s: any) => s.path === harbor) ?? store.scopes[0];
  scope.comments.unshift({ id: "c0ffee00-0000-4000-8000-000000000001", project, body: "Odd old note", by: "Bruce", via: "owner", targetType: "project", targetId: null, itemId: null,
    createdAt: new Date().toISOString(), pin: { targetType: "site", viewport: "phone", x: 1, y: 1 } });
  writeFileSync(file, JSON.stringify(store));
  // the owner and the crew: a note whose spot is unknown (never an ordinary comment: review round 2, T4)
  const h = ok(await raw(`/os/api/agent/projects/${project}/handoff`, OS, { headers: { authorization: `Bearer ${AGENT_KEY}` } }));
  assert.ok(h.handoff.comments.some((c: any) => c.body === "Odd old note" && /spot unknown/.test(c.pin)), JSON.stringify(h.handoff.comments.slice(0, 2)));
  const mine = (await collab()).comments.find((c: any) => c.body === "Odd old note");
  assert.equal(mine.pin.damaged, true);
  ok(await owner(`${api}/handoff`));
  // every restricted reader leaves it out
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showComments: true } }));
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/comments"))), /Odd old note/);
  assert.doesNotMatch(JSON.stringify(ok(await bridge("/handoff"))), /Odd old note/);
  const signed = await share("", robin);
  assert.equal(signed.status, 200);
  assert.doesNotMatch(signed.text, /Odd old note/);
  assert.doesNotMatch((await share("")).text, /Odd old note/);
});

// ── R-C / row 1: Billing needs a fresh, unlocked yes each time its audience widens ──
test("R-C: turning Billing on, a new PIN or sign-in while it's on need Finance unlocked; a new link starts with it off", async () => {
  await lockFinance();
  assert.equal((await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } })).status, 423);
  assert.equal((await collab()).share.showBilling, false);
  await unlockFinance();
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  await lockFinance();
  // a new PIN while Billing is on: locked
  assert.equal((await owner(`${api}/share`, { method: "PUT", body: { enabled: true, pin: "another-pin-1357" } })).status, 423);
  // sign-in turned off then on again while Billing is on: locked
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, collaboratorEnabled: false } }));
  assert.equal((await owner(`${api}/share`, { method: "PUT", body: { enabled: true, collaboratorEnabled: true } })).status, 423);
  await unlockFinance();
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, collaboratorEnabled: true } }));
  // a new link: Billing off, even when the form sends the old tick again
  const rotated = ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, rotate: true, showBilling: true } }));
  assert.equal(rotated.showBilling, false);
  sharePath = "/share/p/" + rotated.token;
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: false } }));
  const back = ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  assert.equal(back.showBilling, false, "turned on again is a new link: Billing off");
  sharePath = "/share/p/" + back.token;
  robin = await signIn("Robin");
});

// ── Row 5: a stale Billing edit is refused ──
test("row 5: a Billing edit made on an older list is refused (409), so a removed invoice can't come back", async () => {
  const data = { client: "Harbor Street Bakery", clientDetail: "", date: "2026-12-01", due: "2099-01-01", items: [{ desc: "Tiny", qty: 1, rate: 0.125 }, { desc: "Tiny too", qty: 1, rate: 0.125 }],
    taxRate: 0, terms: "", notes: "", showQr: false, payUrl: "" };
  ok(await owner(`${api}/billing`)); // Finance opens the first time it's used
  invoice("inv_a", "BW-INV-2026-091", data);
  invoice("inv_b", "BW-INV-2026-092", data);
  const first = ok(await owner(`${api}/billing`));
  const both = ok(await owner(`${api}/billing`, { method: "PUT", body: { docs: [{ kind: "invoice", id: "inv_a" }, { kind: "invoice", id: "inv_b" }], revision: first.revision } }));
  const one = ok(await owner(`${api}/billing`, { method: "PUT", body: { docs: [{ kind: "invoice", id: "inv_a" }], revision: both.revision } }));
  // a tab still showing both sends its list again
  const stale = await owner(`${api}/billing`, { method: "PUT", body: { docs: [{ kind: "invoice", id: "inv_a" }, { kind: "invoice", id: "inv_b" }], revision: both.revision } });
  assert.equal(stale.status, 409);
  assert.deepEqual(ok(await owner(`${api}/billing`)).attached.map((a: any) => a.id), ["inv_a"]);
  assert.equal((await owner(`${api}/billing`, { method: "PUT", body: { docs: [] } })).status, 409, "no revision: refused");
  void one;
});

// ── Row 14: the card's figures round as the document does ──
test("row 14: half-cent prices never make a negative tax", async () => {
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  const page = (await share("", robin)).text;
  const card = page.slice(page.indexOf("BW-INV-2026-091"), page.indexOf("</article>", page.indexOf("BW-INV-2026-091")));
  assert.match(card, /\$0\.25/);
  assert.doesNotMatch(card, /−\$0\.01|-\$0\.01|\$0\.26/);
});

// ── Row 6: a refused form never redraws the Billing card ──
test("row 6: a page drawn for a refused form shows no Billing", async () => {
  const r = await share("/comments", robin, { method: "POST", body: form({ body: "" }), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.ok(r.status >= 400);
  assert.doesNotMatch(markup(r.text), /BW-INV-2026-091|id="billing"/);
});
