// "Where we left off" end to end (server/project-note.ts) against the real server, a stand-in Hermes and a temp project
// root (never a real one or the NAS): a project chat's turn carries the note on its first turn, then again only when the
// file changed, after a turn that failed, and after Hermes compressed the chat; an ordinary chat never does; the owner
// never sees it as if typed (history, the export, the project's saved transcript); the routes are the owner's only (not an
// agent key, not a viewer sign-in); a save over a note changed on disk is refused with both; an offline root is said in
// plain words and nothing is written; share links and collaborators' keys don't expose it; only the Crew stream route
// sends it (not the phone line, rooms or steer), and not with the projects switch off; a send to a compressed chat's
// continuation is the same project chat; and a block comes off history only when the OS recorded sending it to that
// chat (an owner's look-alike stays, a failed turn's and an unfiled chat's are still hidden).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const KEY = "hermes-default-" + "d".repeat(24);
const VIEWER = "viewer-" + "w".repeat(30);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server, root = "", shed = "";
const H = { n: 0, sent: [] as { id: string; input: string }[], history: {} as Record<string, any[]>, continuation: {} as Record<string, string>, fail: new Set<string>() };
const LEFT = /\[Where we left off — from Bruce Works OS\]\n/;
const NOTE_FILE = () => join(shed, "Where we left off.md");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 300)}`); await sleep(60); }
};
const call = async (method: string, path: string, { key, cookie, body }: { key?: string; cookie?: string; body?: unknown } = {}) => {
  const r = await fetch(box.base + path, { method, headers: { ...(key && { authorization: `Bearer ${key}` }), ...(cookie && { cookie: `bwos=${cookie}` }), ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  let data: any = t; try { data = JSON.parse(t); } catch {}
  return { status: r.status, data };
};

before(async () => {
  hermes = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      const json = (v: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/api/sessions" && req.method === "POST") { const id = `chat_${++H.n}`; H.history[id] = []; return json({ session: { id } }); }
      if (url.pathname === "/api/sessions") return json({ sessions: Object.keys(H.history).map((id) => ({ id, title: null, source: "api_server", started_at: 1 })) });
      const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
      if (msgs) return json({ messages: H.history[decodeURIComponent(msgs[1])] ?? [] });
      const chat = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
      if (!chat) return json({});
      const id = decodeURIComponent(chat[1]), input = JSON.parse(b).input;
      H.sent.push({ id, input });
      res.writeHead(200, { "content-type": "text/event-stream" });
      // (a failed turn can still leave the owner's message in the chat's history)
      if (H.fail.has(id)) { (H.history[id] ??= []).push({ role: "user", content: input, timestamp: Date.now() / 1000 }); return res.end(`event: run.failed\ndata: ${JSON.stringify({ error: { message: "busy" } })}\n\n`); }
      const h = (H.history[id] ??= []), t = Date.now() / 1000;
      h.push({ role: "user", content: input, timestamp: t }, { role: "assistant", content: "Got it.", timestamp: t + 1 });
      res.end([["run.started", { run_id: "r1" }], ["assistant.delta", { delta: "Got it." }], ["run.completed", { session_id: H.continuation[id] ?? id }], ["done", {}]]
        .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(""));
    });
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  root = join(box.dir, "nas", "Bruce", "20 - Business");
  shed = join(root, "Garden Shed");
  for (const d of ["Chats", "Docs", "Shared"]) mkdirSync(join(shed, d), { recursive: true });
  writeFileSync(join(shed, "Shared", "plan.txt"), "a shared plan");
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
    c.projects = { roots: [{ path: root, kind: "mine" }] };
  });
  srv = await start(box, { HERMES_KEY_DEFAULT: KEY, BWOS_USERS: `test-viewer:viewer:${VIEWER}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); if (box) rmSync(box.dir, { recursive: true, force: true }); });

async function say(sid: string, input: string) {
  const r = await api.raw("POST", `/os/api/comms/default/sessions/${encodeURIComponent(sid)}/stream`, { input });
  assert.equal(r.status, 200, String(r.data));
  return H.sent.at(-1)!.input;
}
const newProjectChat = async () => {
  const r = await api.post("/os/api/projects/garden-shed/chats", { profile: "default" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.id as string;
};

test("delivered on the first turn, again only when the file changed, and never to an ordinary chat", async () => {
  rmSync(NOTE_FILE(), { force: true });
  const sid = await newProjectChat();
  const first = await say(sid, "Where are we on the shed?");
  assert.match(first, LEFT, "the first turn carries it");
  assert.ok(first.includes("This project has no running note yet") && first.includes(`Its place is ${JSON.stringify(NOTE_FILE())}`), "no note yet: where to start one");
  assert.ok(first.indexOf("[End of project brief]") < first.indexOf("[Where we left off") && first.indexOf("[End of where we left off]") < first.indexOf("[About this chat"),
    "after the brief, before the chat note");
  assert.equal(await say(sid, "ok"), "ok", "not again while nothing changed");

  // the owner starts the note from the project page: the next turn carries it, once
  const started = await api.post("/os/api/projects/garden-shed/note/start");
  assert.equal(started.status, 200, JSON.stringify(started.data));
  const second = await say(sid, "and now?");
  assert.match(second, LEFT);
  assert.ok(second.includes("> # Where we left off: Garden Shed") && second.includes("> ## Now"), "the note's text, quoted");
  assert.equal(await say(sid, "thanks"), "thanks");

  // an agent updates the file in its turn: the next turn carries the new version
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\nUpdated now by Mira\n\n## Now\nRoof on, door next.\n");
  const third = await say(sid, "next?");
  assert.ok(LEFT.test(third) && third.includes("> Roof on, door next."));
  assert.equal(await say(sid, "fine"), "fine");

  // an ordinary chat never gets it
  const plain = (await api.post("/os/api/comms/default/sessions")).data.id;
  assert.doesNotMatch(await say(plain, "hello"), /Where we left off/);
  assert.doesNotMatch(await say(plain, "again"), /Where we left off/);

  // the owner never sees it as text: history, the export, the project's saved transcript
  const hist = (await api.get(`/os/api/comms/default/sessions/${sid}/messages`)).data.filter((m: any) => m.role === "user");
  assert.deepEqual(hist.map((m: any) => [m.content, !!m.left]), [["Where are we on the shed?", true], ["ok", false], ["and now?", true], ["thanks", false], ["next?", true], ["fine", false]]);
  const ex = (await api.get(`/os/api/comms/default/sessions/${sid}/markdown`)).data.markdown;
  assert.ok(ex.includes("Where are we on the shed?") && !ex.includes("Where we left off") && !ex.includes("Roof on"), "the export never has it");
  const saved = await until(() => readdirSync(join(shed, "Chats")).filter((f) => f.endsWith(".md")), (f) => f.length === 1);
  await until(() => readFileSync(join(shed, "Chats", saved[0]), "utf8"), (t) => t.includes("fine"));
  const md = readFileSync(join(shed, "Chats", saved[0]), "utf8");
  assert.ok(!md.includes("Where we left off") && !md.includes("Roof on"), "nor the project's saved transcript");
});

test("a failed turn leaves it to go again; after Hermes compresses the chat it goes once more", async () => {
  const sid = await newProjectChat();
  H.fail.add(sid);
  assert.match(await say(sid, "one"), LEFT);
  H.fail.delete(sid);
  assert.match(await say(sid, "two"), LEFT, "the turn that carried it failed: the next one carries it");
  assert.doesNotMatch(await say(sid, "three"), LEFT, "then it's recorded");
  H.continuation[sid] = `${sid}_cont`; // this turn is the one Hermes compressed
  assert.doesNotMatch(await say(sid, "four"), LEFT);
  assert.match(await say(sid, "five"), LEFT, "the summary may have lost it: sent again");
  assert.doesNotMatch(await say(sid, "six"), LEFT, "later turns in the same continuation aren't new compressions");
  const rec = JSON.parse(readFileSync(join(box.dir, "data", "project-notes.json"), "utf8"));
  assert.ok(!JSON.stringify(rec).includes("Roof on") && !JSON.stringify(rec).includes("five"), "it records versions, never text");
});

test("the routes are the owner's: not an agent key (with or without the cookie), not a viewer sign-in", async () => {
  for (const [method, path, body] of [["GET", "/os/api/projects/garden-shed/note"], ["PUT", "/os/api/projects/garden-shed/note", { text: "x", base: "none" }],
    ["POST", "/os/api/projects/garden-shed/note/start", {}], ["GET", "/os/api/comms/default/sessions/chat_1/note"]] as [string, string, unknown?][]) {
    assert.equal((await call(method, path, { key: AGENT_KEY, body })).status, 403, `${method} ${path}: agent key`);
    assert.equal((await call(method, path, { key: AGENT_KEY, cookie: "x", body })).status, 403, `${method} ${path}: agent key and a cookie`);
    assert.equal((await call(method, path, { cookie: VIEWER, body })).status, 403, `${method} ${path}: viewer`);
  }
  const agentList = (await call("GET", "/os/api/agent/projects", { key: AGENT_KEY })).data;
  const p = agentList.projects.find((x: any) => x.id === "garden-shed");
  assert.equal(p.note, NOTE_FILE(), "agents are told where the file is, not what it says");
  assert.ok(!JSON.stringify(agentList).includes("Roof on"));
});

test("the project page: what's there, who and when; an edit over a changed file is refused with both", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\nUpdated now by Mira\n\n## Now\nRoof on.\n");
  const v = (await api.get("/os/api/projects/garden-shed/note")).data;
  assert.deepEqual([v.state, v.by, v.cut], ["ok", "Mira", false]);
  assert.ok(Number.isFinite(Date.parse(v.at)), "when: the file's own time");
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\nUpdated now by Mira\n\n## Now\nDoor hung.\n");
  const clash = await api.put("/os/api/projects/garden-shed/note", { text: "# Where we left off: Garden Shed\n\n## Now\nmine", base: v.rev });
  assert.equal(clash.status, 409);
  assert.match(clash.data.conflict.text, /Door hung/, "what's there now, to choose from");
  assert.match(readFileSync(NOTE_FILE(), "utf8"), /Door hung/, "nothing written");
  const ok = await api.put("/os/api/projects/garden-shed/note", { text: "# Where we left off: Garden Shed\n\n## Now\nmine", base: clash.data.conflict.rev });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.match(readFileSync(NOTE_FILE(), "utf8"), /^# Where we left off: Garden Shed\nUpdated .* by Bruce\n\n## Now\nmine\n$/);
  assert.equal(ok.data.by, "Bruce");
  assert.equal((await api.post("/os/api/projects/garden-shed/note/start")).status, 409, "Start only where there's none");
  assert.deepEqual(readdirSync(shed).filter((f) => f.startsWith(".")), [], "no temp file left behind");
});

test("share links and collaborators' keys never carry it", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nPRIVATE-LEFT-OFF-MARKER\n");
  const share = await api.put("/os/api/projects/garden-shed/share", { enabled: true });
  assert.equal(share.status, 200, JSON.stringify(share.data));
  const page = await call("GET", `/share/p/${share.data.token}`);
  assert.equal(page.status, 200);
  assert.ok(String(page.data).includes("plan.txt") && !String(page.data).includes("PRIVATE-LEFT-OFF-MARKER") && !String(page.data).includes("Where we left off"));
  assert.equal((await call("GET", `/share/p/${share.data.token}/files/${encodeURIComponent("Where we left off.md")}`)).status, 404);
  const bundle = await api.get("/os/api/projects/garden-shed/share-bundle");
  assert.ok(!JSON.stringify(bundle.data).includes("PRIVATE-LEFT-OFF-MARKER"));
  for (const role of ["viewer", "collaborator"]) {
    const { key } = (await api.post("/os/api/projects/garden-shed/bridge-keys", { label: `Someone ${role}`, role })).data;
    const proj = await call("GET", "/os/api/bridge/v1/project", { key });
    assert.equal(proj.status, 200, JSON.stringify(proj.data));
    assert.ok(!JSON.stringify(proj.data).includes("PRIVATE-LEFT-OFF-MARKER") && !JSON.stringify(proj.data).includes("Where we left off"), role);
    assert.equal((await call("GET", `/os/api/bridge/v1/files/${encodeURIComponent("Where we left off.md")}`, { key })).status, 404, role);
    assert.equal((await call("GET", "/os/api/projects/garden-shed/note", { key })).status, 403, `${role}: not the owner's route`);
  }
});

test("the root offline: said in plain words, nothing written, no block that turn; back again, it goes", async () => {
  const sid = await newProjectChat();
  const away = `${root}.away`;
  renameSync(root, away);
  try {
    const v = await api.get("/os/api/projects/garden-shed/note");
    assert.equal(v.data.state, "offline");
    const put = await api.put("/os/api/projects/garden-shed/note", { text: "x", base: "none" });
    assert.equal(put.status, 503);
    assert.match(put.data.error, /isn't reachable|isn't mounted/);
    assert.doesNotMatch(put.data.error, /ENOENT|EIO|errno|\/mnt|\//, "plain words, no codes or paths");
    assert.doesNotMatch(await say(sid, "offline"), LEFT, "nothing this turn");
    assert.ok(!existsSync(root), "nothing made on local disk");
  } finally { renameSync(away, root); }
  assert.match(await say(sid, "back"), LEFT, "back: the turn carries it");
});

test("only the Crew stream route sends it, a channel's reply into a project chat and a given task's own project chat: not the phone line, rooms or steer", () => {
  const server = join(import.meta.dirname, "..", "server");
  const files = readdirSync(server, { recursive: true }).map(String).filter((f) => /\.(ts|js|mjs)$/.test(f));
  const users = files.filter((f) => /(?:from|import\()\s*["'][./]*(?:[\w-]+\/)*project-note(?:\.ts)?["']/.test(readFileSync(join(server, f), "utf8")));
  assert.deepEqual(users.sort(), ["agent-turn.ts", "app-line/pages/project-doors.ts", "index.ts", "project-collab.ts", "rooms.ts"], "the shared send, the phone project page, Crew routes, AI handoff and rooms read the module");
  const phone = readFileSync(join(server, "app-line/pages/project-doors.ts"), "utf8");
  const phoneUsed = new Set([...phone.matchAll(/projectNote\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...phoneUsed].sort(), ["NOTE_NAME", "readNote"], "the phone page can only read the note");
  // project collaboration only reads the note (AI handoff, a share that ticks it): never sends, saves or starts one
  const collab = readFileSync(join(server, "project-collab.ts"), "utf8");
  const used = new Set([...collab.matchAll(/projectNote\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...used].sort(), ["quoted", "readNote", "updatedBy", "withoutByline"], "read-only helpers only");
  // a room brought in from a project chat quotes the note inside its catch-up (Chat Roadmap piece 3): it reads it, and
  // never sends the [Where we left off] block, records a delivery or writes the file
  const rooms = readFileSync(join(server, "rooms.ts"), "utf8");
  const roomUsed = new Set([...rooms.matchAll(/projectNote\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...roomUsed].sort(), ["quoted", "readNote"], "a room only reads the note");
  const index = readFileSync(join(server, "index.ts"), "utf8");
  const calls = [...index.matchAll(/projectNote\.turn\(/g)];
  assert.equal(calls.length, 1);
  const route = index.lastIndexOf('on("POST", "/os/api/comms/:profile/sessions/:id/stream"', calls[0].index);
  assert.ok(route > 0 && !index.slice(route, calls[0].index).includes("\non("), "inside the Crew stream route");
  // The send Crew → Channels and Give to Agent share (server/agent-turn.ts) is the same as Crew's own, so it carries the
  // note the same way: once, only for a project chat (`pj`: a chat projects.turn knows, and only when the caller asks for
  // the blocks), with the Projects switch on.
  const turn = readFileSync(join(server, "agent-turn.ts"), "utf8");
  assert.deepEqual([...new Set([...turn.matchAll(/projectNote\.(\w+)/g)].map((m) => m[1]))], ["turn"], "nothing else of the module");
  assert.equal([...turn.matchAll(/projectNote\.turn\(/g)].length, 1);
  assert.match(turn, /const pj = blocks \? projects\.turn\(profile, sid\) : null\b/, "only when the caller asks for it");
  assert.match(turn, /const pn = pj && features\.on\("projects"\) \? projectNote\.turn\(profile, sid, \{ root \}\) : null\b/, "only for a project chat, with the switch on");
  // Who sends that way, and when each asks for the blocks: a channel only for a chat that already exists (a new thread
  // never gets it), Give only for a task of a project here (one of a connected project never does).
  const asks = files.flatMap((f) => [...readFileSync(join(server, f), "utf8").matchAll(/await agentTurn\([^{]*\{\s*blocks: ([^,]+),/g)].map((m) => `${f}: ${m[1]}`));
  assert.deepEqual(asks.sort(), ["channels.ts: !!session", 'project-give.ts: row.place.kind === "project"']);
  const senders = files.filter((f) => /\bagentTurn\(/.test(readFileSync(join(server, f), "utf8")));
  assert.deepEqual(senders.sort(), ["agent-turn.ts", "channels.ts", "project-give.ts"], "nobody else sends this way");
});

const userTurns = async (sid: string) => (await api.get(`/os/api/comms/default/sessions/${encodeURIComponent(sid)}/messages`)).data.filter((m: any) => m.role === "user");
const blockOf = (sent: string) => sent.slice(sent.indexOf("[Where we left off"), sent.indexOf("[End of where we left off]") + "[End of where we left off]".length);

test("a send to a compressed chat's continuation is the same project chat: it carries the note, once, and its history hides it", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nCONTINUATION-MARKER\n");
  const sid = await newProjectChat();
  assert.match(await say(sid, "first"), LEFT);
  assert.doesNotMatch(await say(sid, "second"), LEFT);
  // Hermes compressed it somewhere the OS didn't watch (Discord, the phone) and carries it on in a continuation
  const cont = `${sid}_cont2`;
  const db = new DatabaseSync(join(box.dir, "home", ".hermes", "state.db"));
  try {
    db.exec("create table if not exists sessions (id text primary key, source text, title text, display_name text, parent_session_id text, end_reason text, started_at real, last_activity_at real, ended_at real, message_count integer default 0)");
    db.prepare("insert into sessions (id, source, end_reason, started_at) values (?, 'api_server', 'compression', 1)").run(sid);
    db.prepare("insert into sessions (id, source, parent_session_id, started_at) values (?, 'api_server', ?, 2)").run(cont, sid);
  } finally { db.close(); }
  H.history[cont] = [];
  const third = await say(cont, "third");
  assert.ok(LEFT.test(third) && third.includes("> CONTINUATION-MARKER"), "the continuation is a project chat: the note goes");
  assert.doesNotMatch(await say(cont, "fourth"), LEFT, "once");
  assert.doesNotMatch(await say(sid, "fifth"), LEFT, "and the original id is the same chat");
  assert.deepEqual((await userTurns(cont)).map((m: any) => [m.content, !!m.left]), [["third", true], ["fourth", false]], "its history hides it");
});

test("only what the OS sent comes off: an owner's look-alike stays; a failed turn's block and an unfiled chat's blocks stay hidden", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nRECORD-MARKER\n");
  const sid = await newProjectChat();
  const block = blockOf(await say(sid, "one"));
  assert.ok(block.includes("RECORD-MARKER"));
  // the owner types exactly that block (and a shaped look-alike) in an ordinary chat: their words, all of them
  const plain = (await api.post("/os/api/comms/default/sessions")).data.id;
  const typed = `${block}\n\nwhat is this?`, shaped = "[Where we left off — from Bruce Works OS]\nBelow is this project's running note\n> my words\n[End of where we left off]";
  await say(plain, typed);
  await say(plain, shaped);
  assert.deepEqual((await userTurns(plain)).map((m: any) => m.content), [typed, shaped]);
  // a failed turn that carried a new version: its message is in history, without the block
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nRECORD-MARKER two\n");
  H.fail.add(sid);
  assert.match(await say(sid, "two"), LEFT);
  H.fail.delete(sid);
  assert.match(await say(sid, "three"), LEFT, "it failed: sent again");
  // taken out of its project: what the OS sent stays the OS's
  assert.equal((await api.put(`/os/api/comms/default/sessions/${sid}/project`, { project: null })).status, 200);
  assert.doesNotMatch(await say(sid, "four"), LEFT, "no longer a project chat");
  assert.deepEqual((await userTurns(sid)).map((m: any) => m.content), ["one", "two", "three", "four"]);
  const ex = (await api.get(`/os/api/comms/default/sessions/${sid}/markdown`)).data.markdown;
  assert.ok(!ex.includes("Where we left off") && !ex.includes("RECORD-MARKER"), "nor the export");
  const rec = readFileSync(join(box.dir, "data", "sent-blocks.json"), "utf8");
  assert.ok(!rec.includes("RECORD-MARKER") && !rec.includes("Where we left off"), "the record keeps hashes, never text");
});

test("with the projects switch off nothing reads or sends the note; what was sent before still comes off", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nSWITCH-MARKER\n");
  const sid = await newProjectChat();
  assert.match(await say(sid, "on"), LEFT);
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nSWITCH-MARKER changed\n");
  assert.equal((await api.put("/os/api/features", { projects: false })).status, 200);
  try {
    const off = await say(sid, "off");
    assert.ok(!off.includes("Where we left off") && !off.includes("SWITCH-MARKER"), "not sent");
    assert.deepEqual((await userTurns(sid)).map((m: any) => m.content), ["on", "off"], "the earlier block still comes off");
  } finally { assert.equal((await api.put("/os/api/features", { projects: true })).status, 200); }
  assert.match(await say(sid, "back on"), LEFT, "back on: the changed note goes");
});

test("a project chat's header chip reads the note by the chat: its own project's, by any id; nothing for an ordinary chat", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nCHIP-MARKER\n");
  const sid = await newProjectChat();
  const chip = await api.get(`/os/api/comms/default/sessions/${encodeURIComponent(sid)}/note`);
  assert.equal(chip.status, 200, JSON.stringify(chip.data));
  assert.equal(chip.data.state, "ok");
  assert.match(chip.data.text, /CHIP-MARKER/);
  // compressed: its continuation is the same chat, the chip there finds it too (and the project list names both ids)
  const cont = `${sid}_chip_cont`, db = new DatabaseSync(join(box.dir, "home", ".hermes", "state.db"));
  try {
    db.exec("create table if not exists sessions (id text primary key, source text, title text, display_name text, parent_session_id text, end_reason text, started_at real, last_activity_at real, ended_at real, message_count integer default 0)");
    db.prepare("insert into sessions (id, source, end_reason, started_at) values (?, 'api_server', 'compression', 1)").run(sid);
    db.prepare("insert into sessions (id, source, parent_session_id, started_at) values (?, 'api_server', ?, 2)").run(cont, sid);
  } finally { db.close(); }
  assert.match((await api.get(`/os/api/comms/default/sessions/${encodeURIComponent(cont)}/note`)).data.text, /CHIP-MARKER/);
  const listed = (await api.get("/os/api/project-chats")).data.find((c: any) => c.session === sid);
  assert.deepEqual(listed.sessions.sort(), [sid, cont].sort());
  const plain = (await api.post("/os/api/comms/default/sessions")).data.id;
  const none = await api.get(`/os/api/comms/default/sessions/${encodeURIComponent(plain)}/note`);
  assert.equal(none.data.state, "gone");
  assert.ok(!JSON.stringify(none.data).includes("CHIP-MARKER"));
});

test("a chat filed into a project part-way, then taken out: the brief and the note on that later message both stay hidden", async () => {
  writeFileSync(NOTE_FILE(), "# Where we left off: Garden Shed\n\n## Now\nPART-WAY-MARKER\n");
  const sid = (await api.post("/os/api/comms/default/sessions")).data.id;
  assert.doesNotMatch(await say(sid, "first, ordinary"), LEFT);
  assert.equal((await api.put(`/os/api/comms/default/sessions/${sid}/project`, { project: "garden-shed" })).status, 200);
  const filed = await say(sid, "now in the shed");
  assert.ok(filed.startsWith("[Project brief") && LEFT.test(filed), "the brief, then the note, on this later message");
  assert.equal((await api.put(`/os/api/comms/default/sessions/${sid}/project`, { project: null })).status, 200);
  assert.deepEqual((await userTurns(sid)).map((m: any) => m.content), ["first, ordinary", "now in the shed"]);
  const ex = (await api.get(`/os/api/comms/default/sessions/${sid}/markdown`)).data.markdown;
  assert.ok(!ex.includes("Project brief") && !ex.includes("PART-WAY-MARKER"), "nor the export");
});
