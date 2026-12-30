// Share Portal Phase 2 (2026-12-11): click-to-pin notes on a site open for testing and on a pinned live site, voice notes
// with them (Shared/Inbox, the home Whisper), quotes and invoices from Finance on the share link, and the review pages'
// one script and their 3D Showcase. Who may do what: the owner in the OS; on the share link only someone signed in with
// the collaborator PIN, and nothing of a pin, a voice note or a quote reaches anyone else.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type ClientRequest, type IncomingMessage, type Server } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { AGENT_KEY, TOKEN, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const OS = "os.harbor.test", SHARE = "projects.harbor.test";
const LIVE_HOST = "shop.harbor-live.test";
const PIN = "harbor-4821";
const STUDIO = resolve(import.meta.dirname, "fixtures/document-studio-test.html");
// a real two-second recording (review round 1: every voice note is read by ffprobe before it's kept)
const WEBM = readFileSync(resolve(import.meta.dirname, "fixtures/voice/short.webm"));

let box: Box, srv: ChildProcess, project = "", api = "", harbor = "", sharePath = "", robin = "";
let whisper: Server, whisperMode: "ok" | "busy" | "down" = "ok", whisperCalls = 0;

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
const owner = (path: string, opts: { method?: string; body?: unknown; key?: string } = {}) => raw(path, OS, {
  method: opts.method, body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  headers: {
    ...(opts.key ? { authorization: `Bearer ${opts.key}` } : { cookie: `bwos=${TOKEN}` }),
    ...(opts.body === undefined ? {} : { "content-type": "application/json", origin: `https://${OS}` }),
  },
});
const json = (a: Answer) => JSON.parse(a.text);
/** A page's markup without its stylesheet (whose selectors name every class). */
const markup = (html: string) => html.slice(html.indexOf("</style>"));
function ok(a: Answer) { assert.equal(a.status, 200, a.text.slice(0, 300)); return json(a); }
const share = (path: string, cookie = "", opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {}) =>
  raw(sharePath + path, SHARE, { ...opts, headers: { ...(cookie && { cookie }), ...opts.headers } });
const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
const postPin = (fields: Record<string, string>, cookie: string, headers: Record<string, string> = {}) => share("/pins", cookie, {
  method: "POST", body: form(fields), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", ...headers },
});
async function signIn(name: string, pin = PIN) {
  const r = await share("/sign-in", "", { method: "POST", body: form({ name, pin }), headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.equal(r.status, 303, r.text.slice(0, 200));
  return String(r.headers["set-cookie"]?.[0] ?? "").split(";")[0];
}
const B = "----bwos-p2-test";
function multipart(fields: Record<string, string>, name: string, data: Buffer) {
  const parts = Object.entries(fields).map(([k, v]) => `--${B}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("");
  return {
    type: `multipart/form-data; boundary=${B}`,
    head: Buffer.from(`${parts}--${B}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    tail: Buffer.from(`\r\n--${B}--\r\n`), data,
  };
}
const voicePost = (fields: Record<string, string>, name: string, data: Buffer, cookie: string) => {
  const m = multipart(fields, name, data);
  return share("/pins", cookie, { method: "POST", body: Buffer.concat([m.head, m.data, m.tail]), headers: { "content-type": m.type, "sec-fetch-site": "same-origin" } });
};
const inbox = () => join(harbor, "Shared", "Inbox");
const inboxNames = () => (existsSync(inbox()) ? readdirSync(inbox()) : []);
/** The private voice store (review round 2, T6): data/project-voice/<project's lasting name>/<note id>.<ext>. */
const voiceStore = () => join(box.dir, "data", "project-voice");
const voiceFiles = () => (existsSync(voiceStore()) ? readdirSync(voiceStore()).flatMap((d) => readdirSync(join(voiceStore(), d)).map((n) => join(voiceStore(), d, n))) : []);
const collab = async () => ok(await owner(`${api}/collab`));
async function until<T>(check: () => Promise<T | undefined | null | false>, what: string): Promise<T> {
  for (let i = 0; i < 300; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); }
  assert.fail(`timed out waiting for ${what}`);
}
function finance() { return new DatabaseSync(join(box.dir, "finance.sqlite")); }
function invoice(id: string, number: string, status: string, due: string, data: unknown) {
  const db = finance(), at = new Date().toISOString();
  db.prepare("insert into business_invoices (id, client_name, invoice_number, amount, status, issued_date, due_date, notes, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)")
    .run(id, "Harbor Street Bakery", number, "1380.00", status, "2026-12-01", due, "LEDGER-ONLY-WORDS made by mira, approved on a call", at, at);
  if (data) db.prepare("insert into bwos_document_data (ref_id, kind, data, revision, updated_at) values (?,?,?,?,?)").run(id, "invoice", JSON.stringify(data), 1, at);
  db.close();
}

before(async () => {
  whisper = createServer((req, res) => {
    whisperCalls++;
    req.resume();
    req.on("end", () => {
      if (whisperMode === "down") return void res.socket?.destroy();
      if (whisperMode === "busy") { res.writeHead(409, { "content-type": "application/json" }); return void res.end(JSON.stringify({ busy: true })); }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, text: "Make the logo bigger here.\nMy key is sk-abcdefghijklmnopqrstuvwxyz0123456789" }));
    });
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  const wport = (whisper.address() as { port: number }).port;

  box = await sandbox();
  harbor = join(box.dir, "work", "Harbor Street Bakery");
  const site = join(harbor, "Web", "harbor-site");
  mkdirSync(site, { recursive: true });
  mkdirSync(join(harbor, "Shared"), { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor Street Bakery" }));
  writeFileSync(join(site, "index.html"), "<!doctype html><title>Harbor Street</title><h1>HARBOR-HOME</h1>");
  configure(box, (c) => {
    c.allowedHosts = [OS];
    c.projects = { roots: [{ path: join(box.dir, "work"), kind: "client" }], shareBaseUrl: `https://${SHARE}`, siteAddresses: { [OS]: "*.harbor-previews.test", [SHARE]: "*.harbor-try.test" } };
    c.finance = { ...c.finance, documentStudio: STUDIO };
  });
  srv = await start(box, { BWOS_WHISPER_URL: `http://127.0.0.1:${wport}`, BWOS_TEST_PUBLIC_HOSTS: LIVE_HOST });
  project = json(await owner("/os/api/projects")).projects.find((p: any) => p.name === "Harbor Street Bakery").id;
  api = `/os/api/projects/${project}`;
});
after(async () => {
  if (srv) await stop(srv);
  whisper?.close();
});

// ── Live links in a frame ──────────────────────────────────
test("Preview in frame: off by default, the owner's only, https on a public address only", async () => {
  const live = ok(await owner(`${api}/links`, { method: "POST", body: { title: "Harbor shop", url: `https://${LIVE_HOST}/menu` } }));
  assert.equal(live.preview, undefined, "off on a new link");
  // the owner's own sign-in only
  assert.equal((await owner(`${api}/links/${live.id}`, { method: "PATCH", body: { preview: true }, key: AGENT_KEY })).status, 403);
  assert.equal((await owner(`${api}/links/${live.id}`, { method: "PATCH", body: { preview: "yes" } })).status, 400);
  const on = ok(await owner(`${api}/links/${live.id}`, { method: "PATCH", body: { preview: true } }));
  assert.equal(on.preview, true);
  // never a private, loopback, link-local or metadata address, a sign-in in the address, plain http or a name that isn't anywhere
  for (const url of ["http://shop.harbor-live.test/", "https://127.0.0.1/", "https://localhost/", "https://10.0.0.5/", "https://192.168.50.13:3000/",
    "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[fd00:ec2::254]/", "https://100.100.100.200/", "https://nothing-here.invalid/"]) {
    const link = await owner(`${api}/links`, { method: "POST", body: { title: "Somewhere", url } });
    if (link.status !== 200) continue; // refused on the way in already
    const r = await owner(`${api}/links/${json(link).id}`, { method: "PATCH", body: { preview: true } });
    assert.equal(r.status, 400, url);
    assert.doesNotMatch(json(r).error, /\d+\.\d+\.\d+\.\d+|ENOTFOUND|EAI_/, "plain words, no address or code");
    ok(await owner(`${api}/links/${json(link).id}`, { method: "DELETE" }));
  }
  assert.ok((await collab()).activity.some((e: any) => e.text === "Bruce turned on the live preview of “Harbor shop”"));
});

// ── The share link ─────────────────────────────────────────
test("the share page: live sites to test, review pages with one static script, the main page with none", async () => {
  sharePath = "/share/p/" + ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true } })).token;
  const live = (await collab()).links.find((l: any) => l.title === "Harbor shop");
  let page = await share("");
  assert.equal(page.status, 200);
  assert.match(page.text, /Sites to Test/);
  assert.match(page.text, new RegExp(`href="${sharePath}/live/${live.id}"`));
  assert.match(page.text, /Live site/);
  assert.doesNotMatch(page.text, /<script/i, "the project page runs no script");
  assert.doesNotMatch(String(page.headers["content-security-policy"]), /script-src/);

  // the live page: the site framed from its own address only, one script from the link itself, and Open Full Tab
  const view = await share(`/live/${live.id}`);
  assert.equal(view.status, 200);
  const policy = String(view.headers["content-security-policy"]);
  assert.match(policy, new RegExp(`frame-src 'self' https://${LIVE_HOST.replace(/\./g, "\\.")}(;|$)`));
  assert.match(policy, /script-src 'self';/);
  assert.match(policy, /connect-src 'self';/);
  assert.match(policy, /media-src 'self' blob:;/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.doesNotMatch(policy, /unsafe|\*|data:/);
  assert.deepEqual(view.text.match(/<script[^>]*>/gi), [`<script src="${sharePath}/preview.js" defer>`]);
  assert.ok(!/\son[a-z]+=/i.test(view.text) && !/\sstyle=/i.test(view.text), "no handler or inline style");
  assert.match(view.text, new RegExp(`<iframe src="https://${LIVE_HOST}/menu"`));
  assert.match(view.text, /Open Full Tab/);
  // no PIN on the link: nothing about pins but a calm line, no composer, no list
  assert.match(view.text, /data-state="off"/);
  assert.match(view.text, /Pinned notes open once Bruce sets a collaborator PIN on this link/);
  assert.doesNotMatch(markup(view.text), /id="rv-compose"|id="rv-notes"|id="rv-pin"/);
  assert.match(view.text, /id="rv-showcase"[^>]*hidden/, "the 3D Showcase is offered by the script, flat without it");

  // the script: a static file, JavaScript, never sniffed
  const js = await share("/preview.js");
  assert.equal(js.status, 200);
  assert.equal(js.headers["content-type"], "text/javascript; charset=utf-8");
  assert.equal(js.headers["x-content-type-options"], "nosniff");
  assert.equal(js.text, readFileSync(join(import.meta.dirname, "..", "server", "share-review.js"), "utf8"));
  assert.doesNotMatch(js.text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/);
  assert.equal((await share("/preview.js", "", { method: "POST", body: "" })).status, 405);

  // a link the page doesn't show any more, or links hidden on the share link: gone
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showLinks: false } }));
  assert.equal((await share(`/live/${live.id}`)).status, 404);
  assert.doesNotMatch((await share("")).text, /\/live\//);
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showLinks: true } }));
});

test("pins on the share link: 403 with no PIN, 401 before signing in, then numbered notes for that page only", async () => {
  const live = (await collab()).links.find((l: any) => l.title === "Harbor shop");
  const target = `url:${live.id}`;
  const note = { target, viewport: "phone", x: "42", y: "18", body: "Make the <b>logo</b> bigger" };
  let r = await postPin(note, "");
  assert.equal(r.status, 403);
  assert.match(json(r).error, /collaborator PIN/);
  assert.equal((await share(`/pins?target=${encodeURIComponent(target)}`)).status, 403);

  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, pin: PIN, collaboratorEnabled: true } }));
  r = await postPin(note, "");
  assert.equal(r.status, 401);
  assert.equal((await share(`/pins?target=${encodeURIComponent(target)}`)).status, 401);
  const locked = await share(`/live/${live.id}`);
  assert.match(locked.text, /data-state="locked"/);
  assert.match(locked.text, new RegExp(`<a href="${sharePath}#access">Sign in to leave pinned notes</a>`));
  assert.doesNotMatch(markup(locked.text), /id="rv-compose"|id="rv-notes"/);

  robin = await signIn("Robin");
  // from another site: refused before anything is read
  assert.equal((await postPin(note, robin, { origin: "https://elsewhere.test" })).status, 403);
  // what a pin must be: on this page, a place on it in percent, one of the three sizes, words (or a voice note)
  for (const bad of [{ ...note, viewport: "watch" }, { ...note, x: "101" }, { ...note, y: "-1" }, { ...note, x: "NaN" }, { ...note, x: "" },
    { ...note, body: "   " }, { ...note, target: "url:not-a-link" }, { ...note, target: "site:harbor-site" }, { ...note, target: "file:x" }, { ...note, body: "x".repeat(2001) }]) {
    const res = await postPin(bad, robin);
    assert.ok(res.status === 400 || res.status === 404, `${JSON.stringify(bad).slice(0, 80)}: ${res.status}`);
    assert.doesNotMatch(res.text, /Error:|at \w+ \(|\/home\//);
  }
  const first = json(await postPin({ ...note, task: "1" }, robin));
  assert.equal(first.ok, true);
  assert.deepEqual([first.pin.n, first.pin.viewport, first.pin.x, first.pin.y, first.pin.body], [1, "phone", 42, 18, "Make the <b>logo</b> bigger"]);
  assert.equal(first.pin.by, "Robin");
  assert.equal(first.pin.client, true);
  assert.equal(first.pin.spot, "Phone · top middle");
  const second = json(await postPin({ target, viewport: "desktop", x: "12.345", y: "88", body: "Footer phone number is wrong" }, robin));
  assert.deepEqual([second.pin.n, second.pin.x], [2, 12.35]);

  const listed = ok(await share(`/pins?target=${encodeURIComponent(target)}`, robin));
  assert.deepEqual(listed.pins.map((p: any) => p.n), [1, 2]);
  assert.equal(listed.me, "Robin");
  // stored as an ordinary comment with a pin; the task, the activity line and the owner's ping
  const c = await collab();
  const stored = c.comments.find((x: any) => x.id === first.pin.id);
  assert.deepEqual(stored.pin, { targetType: "url", targetId: live.id, viewport: "phone", x: 42, y: 18, taskId: first.pin.taskId });
  const task = c.tasks.find((t: any) => t.id === first.pin.taskId);
  assert.equal(task.title, "Pinned note on Harbor shop");
  assert.equal(task.note, "Make the <b>logo</b> bigger\n\nPhone · top middle on Harbor shop.");
  assert.ok(c.activity.some((e: any) => e.text === "Robin (name typed on the share page) left a note on “Harbor shop” (Phone · top middle) and added it to Tasks"));
  assert.ok(c.pings.some((p: any) => p.via === "link" && p.to === "owner"), "the owner hears about it");

  // the project page: pins only for someone signed in; their words, place and page in the comments
  const out = await share("");
  assert.doesNotMatch(markup(out.text), /Make the &lt;b&gt;logo|Footer phone number|vp-chip|Pinned on/);
  assert.match(markup(out.text), /<h3>A pinned note on a page<\/h3>/, "the task it opened keeps only a heading, naming no page, before sign-in");
  const signed = await share("", robin);
  assert.match(signed.text, /Make the &lt;b&gt;logo&lt;\/b&gt; bigger/);
  assert.match(signed.text, new RegExp(`<span class="vp-chip">Phone · top middle</span><a class="meta" href="${sharePath}/live/${live.id}">Pinned on Harbor shop</a>`));
  assert.doesNotMatch(signed.text, /<b>logo<\/b>/);
  // and the review page itself, signed in: the composer and the list are there for the script to fill
  const page = await share(`/live/${live.id}`, robin);
  assert.match(page.text, /data-state="open"/);
  assert.match(page.text, /<form class="pin-composer" id="rv-compose" hidden/);
  assert.match(page.text, /id="rv-pin" aria-pressed="false" hidden/);

  // the owner sees them in the OS, numbered the same, and in the handoff with where each sits
  const mine = ok(await owner(`${api}/pins?target=${encodeURIComponent(target)}`));
  assert.deepEqual(mine.pins.map((p: any) => [p.n, p.id]), [[1, first.pin.id], [2, second.pin.id]]);
  const handoff = ok(await raw(`/os/api/agent/projects/${project}/handoff`, OS, { headers: { authorization: `Bearer ${AGENT_KEY}` } }));
  assert.ok(handoff.handoff.comments.some((x: any) => x.pin === "Phone · 42%, 18% on Harbor shop"));
  assert.match(handoff.markdown, /\(pinned at Phone · 42%, 18% on Harbor shop\)/);
  // agents read; they never pin through the OS's door or the share link's
  assert.equal((await owner(`${api}/pins`, { method: "POST", body: note, key: AGENT_KEY })).status, 403);
  assert.equal((await raw(`/os/api/agent/projects/${project}/pins`, OS, { method: "POST", body: JSON.stringify(note), headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" } })).status, 404);
  assert.equal((await postPin(note, "", { authorization: `Bearer ${AGENT_KEY}` })).status, 401);
});

test("pins on a site open for testing: only while its run is open; the owner pins in the OS too", async () => {
  const target = "site:harbor-site";
  // not open for testing: the share link can't pin it; the owner can
  assert.equal((await postPin({ target, viewport: "tablet", x: "50", y: "50", body: "Early note" }, robin)).status, 404);
  const mine = ok(await owner(`${api}/pins`, { method: "POST", body: { target, viewport: "tablet", x: 50, y: 50, body: "Hero photo is cropped" } }));
  assert.equal(mine.pin.viewport, "tablet");
  assert.equal((await owner(`${api}/pins`, { method: "POST", body: { target: "site:not-a-site", viewport: "tablet", x: 5, y: 5, body: "x" } })).status, 404);

  ok(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", hours: 24 } }));
  const id = /\/site\/([a-f0-9]{20})"/.exec((await share("", robin)).text)?.[1] ?? "";
  assert.ok(id, "the site is on the share page");
  const page = await share(`/site/${id}`, robin);
  assert.equal(page.status, 200);
  assert.match(page.text, /data-target="site:harbor-site"/);
  assert.match(page.text, /data-state="open"/);
  assert.match(String(page.headers["content-security-policy"]), new RegExp(`frame-src 'self' https://${id}\\.harbor-try\\.test; .*|script-src 'self'`));
  const r = json(await postPin({ target, viewport: "desktop", x: "10", y: "20", body: "Menu prices need the tax" }, robin));
  assert.equal(r.pin.n, 2, "after the owner's own");
  // its run stopped: the share link's pins on it stop too
  ok(await owner(`${api}/sites/run`, { method: "PUT", body: { folder: "harbor-site", stop: true } }));
  assert.equal((await share(`/pins?target=${encodeURIComponent(target)}`, robin)).status, 404);
});

// ── Voice notes ────────────────────────────────────────────
test("voice notes: audio only by name and first bytes, 10 MB at most, kept in the OS's private store, played only with the PIN", async () => {
  const live = (await collab()).links.find((l: any) => l.title === "Harbor shop");
  const fields = { target: `url:${live.id}`, viewport: "phone", x: "60", y: "30", body: "" };
  const before = inboxNames(), voiceBefore = voiceFiles();
  for (const [name, data, code] of [["note.apk", WEBM, 415], ["note.webm", Buffer.from("PK\x03\x04-not-audio"), 415], ["note.txt", WEBM, 415],
    ["note.wav", Buffer.from("RIFF0000AVI xxxx"), 415], ["note.webm", Buffer.alloc(0), 400]] as const) {
    const res = await voicePost(fields, name, data, robin);
    assert.equal(res.status, code, `${name}: ${res.text.slice(0, 120)}`);
  }
  // over 10 MB: a whole answer, nothing kept
  const big = Buffer.concat([WEBM.subarray(0, 4), Buffer.alloc(10 * 1024 * 1024 + 10, 1)]);
  const huge = await voicePost(fields, "long.webm", big, robin);
  assert.equal(huge.status, 413);
  assert.match(json(huge).error, /Voice notes can be up to 10 MB/);
  assert.equal((await voicePost(fields, "note.webm", WEBM, "")).status, 401);
  assert.deepEqual(inboxNames(), before, "nothing refused is kept, no temp file left");
  assert.deepEqual(voiceFiles(), voiceBefore, "nothing refused reaches the voice store");

  whisperMode = "ok";
  const sent = json(await voicePost(fields, "../../Chats/recording.webm", WEBM, robin));
  assert.equal(sent.pin.audio, true);
  assert.equal(sent.pin.body, "Voice note");
  // never in the project's folders: one file in the OS's own store, named by the note's id and what it is (WebM audio)
  assert.deepEqual(inboxNames(), before, "nothing new in Shared/Inbox");
  const kept = voiceFiles().filter((f) => !voiceBefore.includes(f));
  assert.equal(kept.length, 1);
  assert.match(kept[0], new RegExp(`/project-voice/p_[a-f0-9]{16}/${sent.pin.id}\\.weba$`));
  assert.ok(readFileSync(kept[0]).equals(WEBM));
  assert.equal(statSync(kept[0]).mode & 0o777, 0o600);
  assert.equal(statSync(join(kept[0], "..")).mode & 0o777, 0o700);

  // the home Whisper writes its words out, the secret taken out
  const done = await until(async () => {
    const p = ok(await share(`/pins?target=${encodeURIComponent(fields.target)}`, robin)).pins.find((x: any) => x.id === sent.pin.id);
    return p.transcriptStatus === "done" && p;
  }, "the transcript");
  assert.match(done.transcript, /^Make the logo bigger here\./);
  assert.doesNotMatch(done.transcript, /sk-abcdefghijklmnop/);

  // playing it: PIN only, audio, never sniffed, a byte range
  const audio = `/pins/${sent.pin.id}/audio`;
  assert.equal((await share(audio)).status, 401);
  const whole = await share(audio, robin);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers["content-type"], "audio/webm");
  assert.equal(whole.headers["x-content-type-options"], "nosniff");
  assert.ok(whole.body.equals(WEBM));
  const part = await share(audio, robin, { headers: { range: "bytes=0-3" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers["content-range"], `bytes 0-3/${WEBM.length}`);
  assert.ok(part.body.equals(WEBM.subarray(0, 4)));
  assert.equal((await owner(`${api}/pins/${sent.pin.id}/audio`)).status, 200, "the owner plays it in the OS");
  assert.equal((await owner(`${api}/pins/${sent.pin.id}/audio`, { key: AGENT_KEY })).status, 403);
  // the Inbox file itself isn't listed or opened before signing in either
  assert.doesNotMatch((await share("")).text, /Voice note \d/);

  // Whisper busy, then not answering: the note is saved and says so in plain words
  whisperMode = "busy";
  const busy = json(await voicePost({ ...fields, body: "Second take" }, "take.webm", WEBM, robin));
  const b = await until(async () => {
    const p = ok(await owner(`${api}/pins?target=${encodeURIComponent(fields.target)}`)).pins.find((x: any) => x.id === busy.pin.id);
    return p.transcriptStatus === "unavailable" && p;
  }, "busy Whisper");
  assert.equal(b.body, "Second take");
  whisperMode = "down";
  const down = json(await voicePost(fields, "take.webm", WEBM, robin));
  await until(async () => ok(await owner(`${api}/pins?target=${encodeURIComponent(fields.target)}`)).pins.find((x: any) => x.id === down.pin.id).transcriptStatus === "unavailable", "Whisper away");
  whisperMode = "ok";
  const signedPage = await share("", robin);
  assert.match(signedPage.text, /Voice note saved\./);
  assert.match(signedPage.text, new RegExp(`<p class="voice-len">Voice note · 0:02</p><audio controls preload="metadata" src="${sharePath}/pins/${busy.pin.id}/audio">`));
});

test("voice notes: the PIN is checked again once the recording is in; voice has its own caps, never the Inbox's", async () => {
  const live = (await collab()).links.find((l: any) => l.title === "Harbor shop");
  const fields = { target: `url:${live.id}`, viewport: "phone", x: "5", y: "5", body: "Held" };
  const before = inboxNames();
  // the PIN changes while the recording is on its way
  const m = multipart(fields, "held.webm", WEBM);
  let req!: ClientRequest;
  const answer = new Promise<number>((done, fail) => {
    req = request({ host: "127.0.0.1", port: box.port, path: sharePath + "/pins", method: "POST",
      headers: { host: SHARE, cookie: robin, "content-type": m.type, "sec-fetch-site": "same-origin", "transfer-encoding": "chunked" } }, (res) => { res.resume(); res.on("end", () => done(res.statusCode ?? 0)); });
    req.on("error", fail);
  });
  req.write(Buffer.concat([m.head, m.data.subarray(0, 100)]));
  await new Promise((r) => setTimeout(r, 150));
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, pin: "second-pin-2468" } }));
  req.end(Buffer.concat([m.data.subarray(100), m.tail]));
  assert.equal(await answer, 401);
  assert.deepEqual(inboxNames(), before, "nothing kept, no temp file");
  robin = await signIn("Robin", "second-pin-2468");

  // a full Inbox (200 files) doesn't stop a voice note: voice is counted apart (review round 2, T6)
  mkdirSync(inbox(), { recursive: true });
  const fill = 200 - inboxNames().length;
  for (let i = 0; i < fill; i++) writeFileSync(join(inbox(), `filler-${i}.txt`), "x");
  assert.equal((await voicePost(fields, "one-more.webm", WEBM, robin)).status, 200);
  assert.equal(inboxNames().length, 200);
  // the voice store's own cap: 200 recordings a project
  const dir = join(voiceFiles()[0], "..");
  const have = readdirSync(dir).length;
  for (let i = have; i < 200; i++) writeFileSync(join(dir, `${crypto.randomUUID()}.weba`), WEBM);
  const full = await voicePost(fields, "past-the-cap.webm", WEBM, robin);
  assert.equal(full.status, 409);
  assert.match(json(full).error, /as many voice notes as it can hold/);
  assert.equal(readdirSync(dir).length, 200);
  // a typed pin never needs either
  assert.equal((await postPin(fields, robin)).status, 200);
});

test("a replaced link: its pins and voice notes stop at once", async () => {
  const live = (await collab()).links.find((l: any) => l.title === "Harbor shop");
  const old = sharePath;
  const pin = ok(await share(`/pins?target=${encodeURIComponent(`url:${live.id}`)}`, robin)).pins.find((p: any) => p.audio);
  sharePath = "/share/p/" + ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, rotate: true } })).token;
  assert.equal((await raw(`${old}/pins?target=${encodeURIComponent(`url:${live.id}`)}`, SHARE, { headers: { cookie: robin } })).status, 410);
  const gone = await raw(`${old}/pins`, SHARE, { method: "POST", body: form({ target: `url:${live.id}`, viewport: "phone", x: "1", y: "1", body: "late" }), headers: { cookie: robin, "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin" } });
  assert.equal(gone.status, 410);
  assert.notEqual((await raw(`${old}/pins/${pin.id}/audio`, SHARE, { headers: { cookie: robin } })).status, 200);
  robin = await signIn("Robin", "second-pin-2468");
});

// ── Quotes and invoices ────────────────────────────────────
test("quotes and invoices: attached from Finance, off on the link until turned on, PIN only, never a draft or a void one", async () => {
  const data = (due: string, extra = {}) => ({
    client: "Harbor Street Bakery", clientDetail: "", date: "2026-12-01", due, items: [{ desc: "Menu site build", qty: 1, rate: 1200 }, { desc: "Photo edits", qty: 4, rate: 45 }],
    taxRate: 0, terms: "Due in 30 days", notes: "DOC-NOTE-WORDS", showQr: true, payUrl: "https://square.link/u/harbor1", ...extra,
  });
  assert.equal((await owner(`${api}/billing`, { key: AGENT_KEY })).status, 403);
  ok(await owner(`${api}/billing`)); // Finance's database opens the first time the owner uses it (review round 1)
  invoice("inv_sent", "BW-INV-2026-041", "sent", "2099-01-15", data("2099-01-15"));
  invoice("inv_draft", "BW-INV-2026-042", "draft", "2099-01-15", data("2099-01-15"));
  invoice("inv_void", "BW-INV-2026-043", "void", "2099-01-15", data("2099-01-15"));
  invoice("inv_late", "BW-INV-2026-040", "sent", "2026-01-01", data("2026-01-01", { payUrl: "" }));

  assert.equal((await owner(`${api}/billing`, { key: AGENT_KEY })).status, 403);
  const info = ok(await owner(`${api}/billing`));
  assert.equal(info.locked, false);
  assert.deepEqual(info.attached, []);
  assert.ok(["inv_sent", "inv_draft", "inv_void", "inv_late"].every((id) => info.choices.some((c: any) => c.id === id)));
  assert.equal((await owner(`${api}/billing`, { method: "PUT", body: { docs: [{ kind: "invoice", id: "no-such" }] } })).status, 404);
  assert.equal((await owner(`${api}/billing`, { method: "PUT", body: { docs: "all" } })).status, 400);
  const docs = ["inv_sent", "inv_draft", "inv_void", "inv_late"].map((id) => ({ kind: "invoice", id }));
  const put = ok(await owner(`${api}/billing`, { method: "PUT", body: { docs, revision: info.revision } }));
  assert.deepEqual(put.attached.map((a: any) => [a.number, a.status, a.shown]),
    [["BW-INV-2026-041", "sent", true], ["BW-INV-2026-042", "draft", false], ["BW-INV-2026-043", "void", false], ["BW-INV-2026-040", "overdue", true]]);
  assert.ok((await collab()).activity.some((e: any) => e.text === "Bruce attached 4 documents to the Billing card"));

  // off on the link until the owner turns it on, signed in or not
  assert.equal((await collab()).share.showBilling, false);
  assert.doesNotMatch((await share("", robin)).text, /BW-INV-2026/);
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, showBilling: true } }));
  // locked (not signed in): nothing of it at all, not even the chip
  const locked = markup((await share("")).text);
  assert.doesNotMatch(locked, /BW-INV-2026|Quotes &amp; Invoices|id="billing"|billing\/qr/);
  assert.equal((await share("/billing/qr/venmo")).status, 404);

  const page = (await share("", robin)).text;
  const card = page.slice(page.indexOf('id="billing"'), page.indexOf("</section>", page.indexOf('id="billing"')));
  assert.match(card, /BW-INV-2026-041/);
  assert.match(card, /BW-INV-2026-040/);
  assert.match(card, /<span class="badge fail">Overdue<\/span>/);
  assert.doesNotMatch(card, /BW-INV-2026-042|BW-INV-2026-043|Draft|Void/, "never a draft or a void one");
  assert.doesNotMatch(page, /LEDGER-ONLY-WORDS|DOC-NOTE-WORDS|made by mira/, "nothing of the ledger's own notes");
  assert.match(card, /Menu site build/);
  assert.match(card, /\$1,380\.00/);
  assert.match(card, /<a class="btn" href="https:\/\/square\.link\/u\/harbor1" rel="noreferrer noopener" target="_blank">Pay by Card<\/a>/);
  assert.match(card, /href="https:\/\/venmo\.example\/qr"/);
  assert.match(card, new RegExp(`<img src="${sharePath}/billing/qr/venmo" alt="Venmo QR code"`));
  assert.match(card, /<details class="pay-qr-narrow"><summary>Show QR code<\/summary>/);
  assert.match(page, /<a class="pill-link" href="#billing">Billing/);
  // the QR art: the Document Studio page's own PNG, never redrawn, only for someone signed in
  const qr = await share("/billing/qr/zelle", robin);
  assert.equal(qr.status, 200);
  assert.equal(qr.headers["content-type"], "image/png");
  assert.equal(qr.headers["x-content-type-options"], "nosniff");
  const studio = readFileSync(STUDIO, "utf8");
  const zelle = /zelle:\{\s*img:'data:image\/png;base64,([A-Za-z0-9+/=]+)'/.exec(studio)![1];
  assert.ok(qr.body.equals(Buffer.from(zelle, "base64")));

  // live: marked paid in Finance, the page says Paid at once and stops asking to pay
  const db = finance();
  db.prepare("update business_invoices set status = 'paid', paid_date = '2026-12-10' where id = 'inv_sent'").run();
  db.close();
  const paid = (await share("", robin)).text;
  const paidCard = paid.slice(paid.indexOf("BW-INV-2026-041"), paid.indexOf("</article>", paid.indexOf("BW-INV-2026-041")));
  assert.match(paidCard, /<span class="badge pass">Paid<\/span>/);
  assert.doesNotMatch(paidCard, /Pay by Card|venmo/);

  // the owner's static export: none of it
  const bundle = ok(await owner(`${api}/share-bundle`));
  assert.doesNotMatch(JSON.stringify(bundle), /BW-INV-2026|billing/);
  // a link with no PIN: none of it either
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, collaboratorEnabled: false } }));
  assert.doesNotMatch((await share("", robin)).text, /BW-INV-2026/);
  ok(await owner(`${api}/share`, { method: "PUT", body: { enabled: true, collaboratorEnabled: true, pin: PIN } }));
  robin = await signIn("Robin");

  // Finance's lock holds in the OS: nothing of Finance until it's unlocked, and no change
  ok(await raw("/os/api/finance/lock/set", OS, { method: "POST", body: JSON.stringify({ pin: "4821" }), headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: `https://${OS}` } }));
  await raw("/os/api/finance/lock/lock", OS, { method: "POST", body: "{}", headers: { cookie: `bwos=${TOKEN}`, "content-type": "application/json", origin: `https://${OS}` } });
  const shut = ok(await owner(`${api}/billing`));
  assert.deepEqual([shut.locked, shut.attached, shut.choices], [true, [], []]);
  const refused = await owner(`${api}/billing`, { method: "PUT", body: { docs: [], revision: shut.revision } });
  assert.equal(refused.status, 423);
  assert.equal((await collab()).billing.length, 4, "nothing changed");
});
