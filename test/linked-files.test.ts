// Files from a chat (server/linked.ts): a file an agent linked in a conversation opens from that conversation for a
// preview and a download, wherever it is and whatever it is (a zip too), unless it's on the block list. Against the real
// server, with a fake Hermes home whose state.db holds the chat, and a room on disk.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { zipSync, strToU8 } from "fflate";
import { AGENT_KEY, TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { blocked } from "../server/blocked.ts";
import { linkedLoc, locFolder, locIn, parseLoc } from "../src/lib/office.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
let out: string, lib: string;
const CHAT = "crew:default:20261006_120000_aaaa1111", OTHER = "crew:default:20261006_130000_bbbb2222", ROOM = "room:night-shift";
const q = (s: string) => encodeURIComponent(s);
const ZIP = zipSync({ "README.md": strToU8("# drop\n"), "TASK.md": strToU8("do the thing\n") });
const DOCX = zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8("<w:document/>") });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAAJJRU5ErkJggg==", "base64");
const f = (name: string) => join(out, name);

before(async () => {
  box = await sandbox();
  lib = box.library;
  out = join(box.dir, "reviews", "nws-launch"); // outside every agent folder, like ~/reviews on Mira
  mkdirSync(join(out, ".ssh"), { recursive: true });
  writeFileSync(f("REPORT.md"), "# Verdict\n\nShip it.\n");
  writeFileSync(f("bundle.zip"), ZIP);
  writeFileSync(f("Guide v2.docx"), DOCX);
  writeFileSync(f("page-1.png"), PNG);
  writeFileSync(f("unlinked.md"), "never mentioned\n");
  writeFileSync(f("other-chat.md"), "linked somewhere else\n");
  writeFileSync(f(".env"), "STRIPE_KEY=sk_live_x\n");
  writeFileSync(f("auth.json"), `{"token":"x"}`);
  writeFileSync(f("finance.sqlite"), "SQLite format 3\u0000");
  writeFileSync(f("server.pem"), "-----BEGIN PRIVATE KEY-----\n");
  writeFileSync(join(out, ".ssh", "notes.md"), "in a key folder\n");
  symlinkSync(f(".env"), f("innocent.md")); // a link that leads to a secret
  writeFileSync(join(lib, "auth.json"), `{"token":"x"}`); // a secret inside an agent folder is blocked there too
  writeFileSync(join(lib, "notes.md"), "library notes\n");

  // Mira's chat: the links as she writes them (MEDIA lines, one inline), plus one in her Codex commentary only
  const home = join(box.dir, "hermes");
  mkdirSync(home, { recursive: true });
  const db = new DatabaseSync(join(home, "state.db"));
  db.exec(`create table sessions (id text primary key, source text not null, title text, started_at real not null, last_activity_at real, message_count integer default 0);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text);`);
  const sid = (from: string) => from.split(":")[2];
  for (const from of [CHAT, OTHER]) db.prepare("insert into sessions (id, source, started_at) values (?, 'discord', 1)").run(sid(from));
  const say = (from: string, content: string, codex: string | null = null) =>
    db.prepare("insert into messages (session_id, role, content, timestamp, codex_message_items) values (?, 'assistant', ?, 1, ?)").run(sid(from), content, codex);
  say(CHAT, ["Here's the revised guide.", ...["REPORT.md", "bundle.zip", "Guide v2.docx", "page-1.png", ".env", "auth.json", "finance.sqlite",
    "server.pem", ".ssh/notes.md", "innocent.md"].map((n) => `MEDIA:${f(n)}`), `MEDIA:${join(lib, "auth.json")}`].join("\n"));
  say(CHAT, "", JSON.stringify([{ type: "message", phase: "commentary", content: [{ type: "output_text", text: `Saved MEDIA:${f("commentary.md")}` }] }]));
  writeFileSync(f("commentary.md"), "from her notes\n");
  say(OTHER, `MEDIA:${f("other-chat.md")}`);
  db.close();

  // a room whose agent linked the zip
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(join(box.dir, "data", "rooms", "night-shift.json"), JSON.stringify({
    id: "night-shift", name: "Night shift", members: ["default"], lead: null, createdAt: now, updatedAt: now,
    messages: [{ id: "m1", at: now, from: "default", text: `The drop is ready.\nMEDIA:${f("bundle.zip")}`, kind: "message" }],
    sessions: {}, seen: {}, needsYou: false, running: false, speaking: null, speakingSince: null, queue: [],
  }));

  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_HERMES_HOME: home, BWOS_NAS_ROOT: join(box.dir, "no-nas"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the block list: logins, keys, secrets, databases, browser profiles and system folders; ordinary work files pass", () => {
  for (const p of ["/home/b/.env", "/home/b/x/.env.local", "/home/b/.codex/auth.json", "/home/b/.claude/.credentials.json", "/home/b/app/runtime-data/server-secret",
    "/home/b/os/data/vapid.json", "/home/b/os/data/finance/finance.sqlite", "/home/b/.hermes/state.db", "/home/b/x/key.pem", "/home/b/x/id_ed25519",
    "/home/b/.ssh/config", "/home/b/.config/bruce-works-os/config.json", "/home/b/p/chrome-profile/Default/Cookies", "/home/b/p/Default/Login Data",
    "/etc/passwd", "/proc/self/environ", "/root/notes.md", "/home/b/.git-credentials", "/home/b/x/client_secret_123.json", "/home/b/x/token.json"]) {
    assert.ok(blocked(p), `blocked: ${p}`);
  }
  for (const p of ["/home/b/reviews/x/REPORT.md", "/home/b/reviews/x/bundle.zip", "/home/b/x/.env.example", "/home/b/x/Guide.docx", "/tmp/hermes/out.pdf",
    "/home/b/x/design-tokens.md", "/home/b/x/secret-garden.png", "/home/b/x/Northwind-Staffing-Launch-Guide-v2.pdf"]) {
    assert.equal(blocked(p), null, `allowed: ${p}`);
  }
});

test("the address of a file from a chat round-trips, and its folder is still from that chat", () => {
  const loc = linkedLoc(CHAT, "/home/owner/reviews/x/Guide v2.docx");
  assert.equal(loc, `c/${CHAT}/home/owner/reviews/x/Guide v2.docx`);
  assert.deepEqual(parseLoc(loc), { src: "linked", from: CHAT, path: "home/owner/reviews/x/Guide v2.docx" });
  assert.equal(locFolder(loc), `c/${CHAT}/home/owner/reviews/x`);
  assert.equal(locIn(locFolder(loc), "copy.docx"), `c/${CHAT}/home/owner/reviews/x/copy.docx`);
  assert.deepEqual(parseLoc(`c/${ROOM}/tmp/a.pdf`), { src: "linked", from: ROOM, path: "tmp/a.pdf" });
  assert.equal(parseLoc("c/crew:default/tmp/a.pdf"), null, "a chat without a session isn't one");
});

test("without the chat, a file outside the agent folders stays refused, as before", async () => {
  const r = await api.get(`/os/api/doc?path=${q(f("REPORT.md"))}`);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /outside readable folders/);
  assert.equal((await api.get(`/os/api/office/locate?path=${q(f("Guide v2.docx"))}`)).status, 404);
});

test("from the chat that linked it: a Markdown report reads, a zip downloads, a picture shows, a preview knows them", async () => {
  const md = await api.get(`/os/api/doc?path=${q(f("REPORT.md"))}&from=${q(CHAT)}`);
  assert.equal(md.status, 200, JSON.stringify(md.data));
  assert.equal(md.data.kind, "markdown");
  assert.match(md.data.content, /Ship it/);

  const zip = await fetch(`${box.base}/os/api/doc/raw?path=${q(f("bundle.zip"))}&from=${q(CHAT)}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(zip.status, 200);
  assert.deepEqual(Buffer.from(await zip.arrayBuffer()), Buffer.from(ZIP), "the zip's own bytes");

  const png = await fetch(`${box.base}/os/api/media?path=${q(f("page-1.png"))}&from=${q(CHAT)}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(png.status, 200);
  assert.equal(png.headers.get("content-type"), "image/png");

  const info = await api.get(`/os/api/preview/info?doc=${q(f("bundle.zip"))}&from=${q(CHAT)}`);
  assert.equal(info.status, 200, JSON.stringify(info.data));
  assert.equal(info.data.name, "bundle.zip");
  assert.equal(info.data.size, ZIP.length);

  const note = await api.get(`/os/api/doc?path=${q(f("commentary.md"))}&from=${q(CHAT)}`);
  assert.equal(note.status, 200, "a link in her commentary between tool calls counts: Crew shows it there");
});

test("a Word file from a chat opens in Office read-only, and can't be saved over", async () => {
  const at = await api.get(`/os/api/office/locate?path=${q(f("Guide v2.docx"))}&from=${q(CHAT)}`);
  assert.equal(at.status, 200, JSON.stringify(at.data));
  assert.equal(at.data.loc, linkedLoc(CHAT, f("Guide v2.docx")));
  const meta = await api.get(`/os/api/office/open?loc=${q(at.data.loc)}`);
  assert.equal(meta.status, 200, JSON.stringify(meta.data));
  assert.equal(meta.data.writable, false);
  assert.match(meta.data.why, /read-only/);
  assert.equal(meta.data.canCreate, false, "nothing is written next to it either");
  assert.match(meta.data.where, /^From a chat → /);
  const bytes = await fetch(`${box.base}/os/api/office/file?loc=${q(at.data.loc)}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(bytes.status, 200);
  assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), Buffer.from(DOCX));
  const save = await api.put(`/os/api/office/file?loc=${q(at.data.loc)}&rev=${q(meta.data.rev)}`, DOCX);
  assert.equal(save.status, 403);
  assert.deepEqual(readFileSync(f("Guide v2.docx")), Buffer.from(DOCX), "the file is untouched");
  const copy = await api.raw("POST", `/os/api/office/create?folder=${q(locFolder(at.data.loc))}&name=${q("Guide v3.docx")}`, DOCX);
  assert.equal(copy.status, 403, "no new file beside it either");
});

test("only what that chat linked: a file never mentioned, or linked in another chat, stays shut", async () => {
  const none = await api.get(`/os/api/doc?path=${q(f("unlinked.md"))}&from=${q(CHAT)}`);
  assert.equal(none.status, 403);
  assert.match(none.data.error, /isn't linked in this conversation/);
  assert.equal((await api.get(`/os/api/doc?path=${q(f("other-chat.md"))}&from=${q(CHAT)}`)).status, 403);
  assert.equal((await api.get(`/os/api/doc?path=${q(f("other-chat.md"))}&from=${q(OTHER)}`)).status, 200, "it opens from its own chat");
  assert.equal((await api.get(`/os/api/doc?path=${q(f("REPORT.md"))}&from=${q("crew:nobody:20261006_120000_aaaa1111")}`)).status, 403, "an agent that isn't on this OS");
  assert.equal((await api.get(`/os/api/doc?path=${q(f("REPORT.md"))}&from=${q("crew:default")}`)).status, 400, "not a chat");
  assert.equal((await api.get(`/os/api/doc?path=${q(`${out}/../nws-launch/REPORT.md`)}&from=${q(CHAT)}`)).status, 400, "no .. in the path");
});

test("blocked even when the chat linked it: secrets, keys, databases, a key folder, a link that leads to a secret", async () => {
  for (const name of [".env", "auth.json", "finance.sqlite", "server.pem", ".ssh/notes.md", "innocent.md"]) {
    const r = await fetch(`${box.base}/os/api/doc/raw?path=${q(f(name))}&from=${q(CHAT)}`, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(r.status, 403, name);
    assert.doesNotMatch(await r.text(), /sk_live|token|PRIVATE/, `${name}: nothing of it is sent`);
  }
  const lib = await api.get(`/os/api/doc?path=${q(join(box.library, "auth.json"))}&from=${q(CHAT)}`);
  assert.equal(lib.status, 403, "a secret inside an agent folder is blocked there too");
  assert.equal((await api.get(`/os/api/doc?path=${q(join(box.library, "notes.md"))}`)).status, 200, "the agent folders still open as before");
});

test("a room's files open from that room", async () => {
  const r = await fetch(`${box.base}/os/api/doc/raw?path=${q(f("bundle.zip"))}&from=${q(ROOM)}`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(r.status, 200);
  assert.equal((await api.get(`/os/api/doc?path=${q(f("REPORT.md"))}&from=${q(ROOM)}`)).status, 403, "the room never linked the report");
});

test("agents can't open files from a chat, even with the login cookie", async () => {
  const auth = { cookie: `bwos=${TOKEN}`, authorization: `Bearer ${AGENT_KEY}` };
  for (const path of [`/os/api/doc?path=${q(f("REPORT.md"))}&from=${q(CHAT)}`, `/os/api/doc/raw?path=${q(f("bundle.zip"))}&from=${q(CHAT)}`,
    `/os/api/media?path=${q(f("page-1.png"))}&from=${q(CHAT)}`, `/os/api/preview/info?doc=${q(f("bundle.zip"))}&from=${q(CHAT)}`,
    `/os/api/office/locate?path=${q(f("Guide v2.docx"))}&from=${q(CHAT)}`, `/os/api/office/open?loc=${q(linkedLoc(CHAT, f("Guide v2.docx")))}`]) {
    const r = await fetch(box.base + path, { headers: auth });
    assert.ok(r.status === 403 || r.status === 401, `${path}: ${r.status}`);
  }
});
