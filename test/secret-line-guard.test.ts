// A /secret line never becomes chat, anywhere every server entry that takes the owner's words to an
// agent refuses a box holding a /secret line (src/lib/secret-line.ts holdsSecretLine: on any line, behind any number of
// slash words such as /queue), with fixed words, before anything is stored, logged, queued or sent. One OS here with a
// stand-in Hermes that writes down every request: Crew's stream and steer, Rooms (a message, a room brought in from a
// chat), Channels (a note, a thread, a reply), and an ask's answer (typed and per question). After each refusal, the
// made-up value is nowhere: not in anything Hermes got, the OS's output, or any file under the OS's folders.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, configure, logOf, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { fakeHermes } from "./fake-hermes-state.ts";
import { SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";

const MARK = "ZQXguard5b2e-made-up-value-never-stored"; // made up, and not secret-shaped (redact() can't hide a leak)
const OTTO_KEY = "otto-key-" + "o".repeat(30);
let box: Box, srv: ChildProcess, hermes: Server;
let mh: ReturnType<typeof fakeHermes>, oh: ReturnType<typeof fakeHermes>;
const heard: string[] = []; // every request Hermes got: method, address and body
const streams = new Set<ServerResponse>();

const call = (key: string | null) => async (method: string, path: string, body?: unknown) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`; else headers.cookie = `bwos=${TOKEN}`;
  const r = await fetch(box.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
};
const owner = call(null), mira = call(AGENT_KEY);

/** Every file under a folder, read as bytes (a database too): the made-up value must be in none of them. */
function filesUnder(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) filesUnder(p, out);
    else if (st.isFile() && st.size < 64 * 1024 * 1024) out.push(p);
  }
  return out;
}
function noTrace(what: string) {
  assert.ok(!heard.some((h) => h.includes(MARK)), `${what}: Hermes never got the value`);
  assert.ok(!logOf(srv).includes(MARK), `${what}: the OS's output never holds it`);
  for (const f of filesUnder(box.dir)) {
    const bytes = readFileSync(f);
    assert.ok(!bytes.includes(MARK) && !bytes.includes(Buffer.from(MARK, "utf16le")), `${what}: ${f.slice(box.dir.length)} never holds it`);
  }
}
function refused(r: { status: number; data: any; text: string }, what: string) {
  assert.equal(r.status, 400, `${what}: refused (${r.text.slice(0, 200)})`);
  assert.equal(r.data.error, SECRET_NOT_CHAT, `${what}: in the fixed words`);
  assert.ok(!r.text.includes(MARK), `${what}: the answer never echoes it`);
}
// the shapes a box can hold it in: on its own, behind send words, on a later line
const LINES = [`/secret MADE_UP_KEY ${MARK}`, `/queue /secret MADE_UP_KEY ${MARK}`, `/steer /now /secret MADE_UP_KEY ${MARK}`,
  `first line\n/secret MADE_UP_KEY ${MARK}`, `hello\r\n  /QUEUE /Secret made_up ${MARK}`];

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "home", ".hermes");
  mh = fakeHermes(home);
  oh = fakeHermes(join(home, "profiles", "otto"));
  mh.session("mira-chat", "api_server", "Mira's chat");
  mh.say("mira-chat", "user", "earlier words");
  mh.say("mira-chat", "assistant", "an earlier answer");
  oh.session("otto-chat", "api_server", "Otto's chat");
  let made = 0;
  hermes = createServer((req, res) => {
    let url = req.url ?? "", body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => heard.push(`${req.method} ${url} ${body}`));
    const p = /^\/p\/([^/]+)(\/.*)$/.exec(url);
    const fh = p && decodeURIComponent(p[1]) === "otto" ? oh : mh;
    if (p) url = p[2];
    if (req.method === "POST" && url === "/api/sessions") {
      const id = `made-${++made}`;
      fh.session(id);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id }));
    }
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: run.started\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`);
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    fh.handle(req, res, url);
  });
  const api = await new Promise<string>((r) => hermes.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(hermes.address() as any).port}`)));
  configure(box, (cfg) => { cfg.hermes = { api, profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] }; });
  srv = await start(box, { BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_KEY}`, HOME: join(box.dir, "home"), HERMES_HOME: home,
    HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24), HERMES_KEY_OTTO: "hermes-otto-" + "o".repeat(24) });
});
after(async () => {
  if (srv) await stop(srv);
  for (const s of streams) s.destroy();
  hermes?.closeAllConnections?.();
  hermes?.close();
  mh?.close(); oh?.close();
});

test("Crew: the chat stream and steer refuse a /secret line before Hermes is asked", async () => {
  for (const line of LINES) {
    refused(await owner("POST", "/os/api/comms/default/sessions/mira-chat/stream", { input: line }), `stream ${JSON.stringify(line.slice(0, 20))}`);
    refused(await owner("POST", "/os/api/comms/default/runs/run-1/steer", { input: line }), `steer ${JSON.stringify(line.slice(0, 20))}`);
  }
  // a CHOICE tap holding one is refused the same way, before the reply it names is even looked at
  refused(await owner("POST", "/os/api/comms/default/sessions/mira-chat/stream", { input: LINES[1], choiceFor: "made-up-reply" }), "a choice");
  assert.ok(!heard.some((h) => /\/chat\/stream|\/steer/.test(h)), "nothing was streamed or steered");
  noTrace("Crew");
});

test("Rooms: a message and a room brought in from a chat refuse it, and the room keeps nothing", async () => {
  const room = await owner("POST", "/os/api/rooms", { name: "Made up room", members: ["default", "otto"] });
  assert.equal(room.status, 200, room.text);
  const id = room.data.id;
  for (const line of LINES) {
    refused(await owner("POST", `/os/api/rooms/${id}/messages`, { text: line }), "room message");
    refused(await owner("POST", `/os/api/rooms/${id}/messages`, { text: line, deliberate: true }), "room deliberation");
  }
  const after = await owner("GET", `/os/api/rooms/${id}`);
  assert.equal(after.data.messages.filter((m: any) => m.from === "bruce").length, 0, "nothing from the owner went into the room");
  assert.equal(after.data.running, false);
  const rooms = (await owner("GET", "/os/api/rooms")).data.rooms.length;
  refused(await owner("POST", "/os/api/rooms/from-chat", { profile: "default", session: "mira-chat", members: ["default", "otto"], text: LINES[3] }), "from a chat");
  assert.equal((await owner("GET", "/os/api/rooms")).data.rooms.length, rooms, "no room was made");
  noTrace("Rooms");
});

test("Channels: a note, a message to an agent and a reply in a thread refuse it, and the channel keeps nothing", async () => {
  const list = await owner("GET", "/os/api/channels");
  assert.equal(list.status, 200, list.text);
  const ch = list.data.channels.find((c: any) => c.slug === "general") ?? list.data.channels[0];
  const before = (await owner("GET", `/os/api/channels/${ch.id}`)).data.posts.length;
  for (const line of LINES) {
    refused(await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: line, note: true }), "a note");
    refused(await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: line }), "to the channel's agent");
    refused(await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: line, thread: "new", agent: "default" }), "a new thread");
    refused(await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: `@Mira ${line}` }), "an @mention");
  }
  // a reply into a thread the channel holds: start one with plain words first, then reply with the line
  const ok = await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: "plain made-up words", thread: "new", agent: "default" });
  assert.equal(ok.status, 200, ok.text);
  refused(await owner("POST", `/os/api/channels/${ch.id}/posts`, { text: LINES[2], reply: ok.data.post.id }), "a reply");
  const posts = (await owner("GET", `/os/api/channels/${ch.id}`)).data.posts;
  assert.equal(posts.length, before + 1, "only the plain post went in");
  noTrace("Channels");
});

test("an ask's answer: typed or per question, a /secret line is refused and the ask stays waiting", async () => {
  const typed = await mira("POST", "/os/api/agent/asks", { kind: "question", title: "Made up question" });
  assert.equal(typed.status, 200, typed.text);
  for (const line of [LINES[0], LINES[1], `fine\n${LINES[0]}`]) refused(await owner("POST", `/os/api/asks/${typed.data.ask?.id ?? typed.data.id}/answer`, { answer: line }), "a typed answer");
  const asked = await mira("POST", "/os/api/agent/asks", { kind: "question", title: "Made up questions", questions: [{ id: "one", prompt: "Which made-up thing?", choices: ["A", "B"] }] });
  assert.equal(asked.status, 200, asked.text);
  const qid = asked.data.ask?.id ?? asked.data.id;
  refused(await owner("POST", `/os/api/asks/${qid}/answer`, { answer: { answers: [{ id: "one", choices: ["A"], say: LINES[1] }] } }), "an answer per question");
  const list = (await owner("GET", "/os/api/asks")).data;
  for (const id of [typed.data.ask?.id ?? typed.data.id, qid]) assert.equal(list.waiting.find((a: any) => a.id === id)?.status, "waiting", "still waiting");
  noTrace("asks");
});
