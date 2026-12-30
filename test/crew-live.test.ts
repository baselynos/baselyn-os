// Crew live: a Crew chat follows a reply step by step, Discord-quick, wherever the turn started. Against the real server,
// a fake Hermes home whose state.db is shaped like Mira's (with a Codex model her words between tool calls live only in
// codex_message_items) and a fake Hermes API that serves those rows the way the real one does (content, never the items).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TOKEN, client, sandbox, start, stop, type Box } from "./helpers.ts";
import { sse } from "./push-fake.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server, db: DatabaseSync;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => Promise<T> | T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 400)}`); await sleep(100); }
};
const now = () => Date.now() / 1000;
const items = (...parts: [string, string][]) => JSON.stringify(parts.map(([phase, text]) => ({ type: "message", role: "assistant", phase, content: [{ type: "output_text", text }] })));
const call = (id: string, name = "terminal") => JSON.stringify([{ id, type: "function", function: { name, arguments: "{}" } }]);
function say(sid: string, role: string, content: string, at: number, extra: { calls?: string; callId?: string; codex?: string } = {}) {
  db.prepare(`insert into messages (session_id, role, content, tool_calls, tool_call_id, timestamp, codex_message_items) values (?, ?, ?, ?, ?, ?, ?)`)
    .run(sid, role, content, extra.calls ?? null, extra.callId ?? null, at, extra.codex ?? null);
  db.prepare("update sessions set message_count = message_count + 1, last_activity_at = ? where id = ?").run(at, sid);
}
// Crew live's poll as Crew → Schedules shows it: server/timers.ts counts each finished pass (runsDone). Counting passes
// instead of ms keeps "on the next look" true on a busy machine, where a look can come late but is still the next one.
const crewLive = async () => (await api.get("/os/api/schedules")).data.items.find((i: any) => i.source === "os" && i.id === "crew-live");
const passes = (n: number) => until(crewLive, (l) => l.runsDone >= n, 60_000);
type Tab = Awaited<ReturnType<typeof sse>>;
/** What each tab had been told up to now: a "mark nothing read" sends every tab `sync` after everything sent before it. */
async function heard(...tabs: Tab[]) {
  const syncs = (t: Tab) => t.events.filter((e) => e.event === "sync").length;
  const from = tabs.map(syncs);
  assert.equal((await api.post("/os/api/notify/read", { ids: [] })).status, 200);
  await until(() => tabs.every((t, i) => syncs(t) > from[i]), (ok) => ok, 60_000);
  return tabs.map((t, i) => { let n = 0; return { events: t.events.slice(0, t.events.findIndex((e) => e.event === "sync" && ++n > from[i])) }; });
}

before(async () => {
  box = await sandbox();
  const home = join(box.dir, "hermes");
  mkdirSync(home, { recursive: true });
  db = new DatabaseSync(join(home, "state.db"));
  db.exec(`
    pragma journal_mode = wal;
    create table sessions (id text primary key, source text not null, title text, started_at real not null, last_activity_at real, message_count integer default 0);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text);
  `);
  const t = now() - 120;
  for (const [id, source] of [["done", "api_server"], ["going", "discord"], ["dead", "api_server"], ["night", "cron"], ["timed", "api_server"], ["odd", "api_server"], ["under", "api_server"],
    ["one", "api_server"], ["files-here", "api_server"], ["files-away", "discord"], ["files-out", "api_server"], ["files-link", "api_server"], ["files-kinds", "api_server"], ["files-later", "api_server"], ["files-size", "api_server"], ["files-settle", "api_server"], ["bridge", "api_server"],
    ["pic-orphan", "api_server"], ["pic-failed", "api_server"], ["pic-long", "api_server"]]) {
    db.prepare("insert into sessions (id, source, started_at, last_activity_at) values (?, ?, ?, ?)").run(id, source, t, t);
  }
  // a finished turn: two tool rounds with her words only in the Codex items, then the answer (whose row opens with a note too)
  say("done", "user", "check the disks", t);
  say("done", "assistant", "", t + 1, { calls: call("c1"), codex: items(["commentary", "Checking the pool first."]) });
  say("done", "tool", "pool ONLINE", t + 2, { callId: "c1" });
  say("done", "assistant", "", t + 3, { calls: call("c2"), codex: items(["commentary", "Pool's fine. Now the SMART data."]) });
  say("done", "tool", "3 disks PASSED", t + 4, { callId: "c2" });
  say("done", "assistant", "All three disks are healthy.", t + 5, { codex: items(["commentary", "One last look."], ["final_answer", "All three disks are healthy."]) });
  // a turn still going (started on Discord): its newest step is a tool's result
  say("going", "user", "find the invoice", now() - 30);
  say("going", "assistant", "", now() - 20, { calls: call("g1", "search_files"), codex: items(["commentary", "Looking in Finance."]) });
  say("going", "tool", "2 matches", now() - 10, { callId: "g1" });
  // a turn that died mid-tool an hour ago (a restart): not "still going"
  say("dead", "user", "restart the gateway", now() - 3600);
  say("dead", "assistant", "", now() - 3590, { calls: call("d1") });
  say("dead", "tool", "restarting", now() - 3580, { callId: "d1" });

  // a real turn's row times (Mira, 2026-12-09): the owner's message, one assistant row with two tool calls, their results,
  // the answer. Hermes ran the two side by side and saved both results after the batch, so neither has a time of its own.
  // The second is a command that exited 1 (it worked; the exit code stays in its detail).
  const two = JSON.stringify([{ id: "v1", type: "function", function: { name: "vision_analyze", arguments: "{}" } }, { id: "v2", type: "function", function: { name: "terminal", arguments: "{\"command\":\"ls /nope\"}" } }]);
  say("timed", "user", "what does this say", 1796784550.75);
  say("timed", "assistant", "", 1796784555.09, { calls: two });
  say("timed", "tool", "It shows promo credits.", 1796784565.39, { callId: "v1" });
  say("timed", "tool", JSON.stringify({ output: "ls: /nope: No such file", exit_code: 1, error: null }), 1796784565.64, { callId: "v2" });
  say("timed", "assistant", "Yep, the expiration is the catch.", 1796784571.43);
  // times that aren't sane: a result saved before its call, an answer more than a day after the question
  say("odd", "user", "again", 1796700000);
  say("odd", "assistant", "", 1796790000, { calls: call("o1") });
  say("odd", "tool", JSON.stringify({ output: "fine", exit_code: 0 }), 1796789990, { callId: "o1" });
  say("odd", "assistant", "Done.", 1796790001);
  // one call a row: each step has its own time. The tool's own error signals: an error and no output, success false
  say("one", "user", "check both", 1796784550);
  say("one", "assistant", "", 1796784552, { calls: JSON.stringify([{ id: "n1", type: "function", function: { name: "terminal", arguments: "{}" } }]) });
  say("one", "tool", JSON.stringify({ output: "", exit_code: -1, error: "Command timed out after 60 s" }), 1796784556.5, { callId: "n1" });
  say("one", "assistant", "", 1796784557, { calls: JSON.stringify([{ id: "n2", type: "function", function: { name: "send_message", arguments: "{}" } }]) });
  say("one", "tool", JSON.stringify({ success: false, error: "channel not found" }), 1796784559, { callId: "n2" });
  say("one", "assistant", "Neither went through.", 1796784560);

  // a reply being written: one call answered, the next one's result not saved yet (it's under way)
  say("under", "user", "look again", now() - 40);
  say("under", "assistant", "", now() - 30, { calls: call("u1") });
  say("under", "tool", "ok", now() - 25, { callId: "u1" });
  say("under", "assistant", "", now() - 5, { calls: call("u2", "read_file") });

  // the owner's files (server/chat-files.ts): what the OS's chat upload took in, in Library/Inbox/Mira/From the owner/
  const inbox = join(box.library, "Inbox", "Mira", "From Bruce"), elsewhere = join(box.dir, "elsewhere");
  mkdirSync(inbox, { recursive: true }); mkdirSync(elsewhere, { recursive: true });
  // each file as the upload left it: about 1 KB (what the block prints), written before the message that names it
  const t2 = now() - 100;
  const put = (path: string, at = t2 - 5, n = 1500) => { writeFileSync(path, "x".repeat(n)); utimesSync(path, at, at); };
  put(join(inbox, "shelf.png")); put(join(inbox, "sheet.csv"), t2 - 5, 1100);
  put(join(elsewhere, "secret.png"));
  symlinkSync(join(elsewhere, "secret.png"), join(inbox, "looks-local.png"));
  put(join(inbox, "quote.pdf")); put(join(inbox, "walkthrough.mp4"));
  put(join(inbox, "replaced.png"), t2 + 600); // archived after the message, and another upload took the name since
  put(join(inbox, "settling.png"), t2 + 2);   // the share set its time a moment after the message was saved
  const kindOf = (p: string) => (/\.png$/.test(p) ? "image" : /\.pdf$/.test(p) ? "doc" : /\.mp4$/.test(p) ? "video" : "file");
  const block = (...paths: string[]) => `[Files from Bruce — saved on this machine]\n${paths.map((p) => `- ${p} (${kindOf(p)}, 1 KB)`).join("\n")}`;
  say("files-here", "user", `the shelf\n\n${block(join(inbox, "shelf.png"), join(inbox, "sheet.csv"))}`, t2);
  say("files-here", "assistant", "Got them.", t2 + 1);
  say("files-away", "user", `the shelf\n\n${block(join(inbox, "shelf.png"))}`, t2);
  say("files-out", "user", `typed by hand\n\n${block(join(inbox, "shelf.png"), join(elsewhere, "secret.png"))}`, t2);
  say("files-link", "user", `a link\n\n${block(join(inbox, "looks-local.png"))}`, t2);
  say("files-kinds", "user", `the quote\n\n${block(join(inbox, "shelf.png"), join(inbox, "quote.pdf"), join(inbox, "walkthrough.mp4"))}`, t2);
  say("files-later", "user", `the old shelf\n\n${block(join(inbox, "replaced.png"))}`, t2);
  say("files-size", "user", `the sheet\n\n${block(join(inbox, "sheet.csv")).replace("1 KB", "9 KB")}`, t2);
  say("files-settle", "user", `just sent\n\n${block(join(inbox, "settling.png"))}`, t2);

  // a call through Hermes' tool bridge (deferred tools): "tool_call" holding the real call, its result under the real name
  say("bridge", "user", "make a sign", t2);
  say("bridge", "assistant", "", t2 + 1, { calls: JSON.stringify([{ id: "b1", type: "function", function: { name: "tool_call",
    arguments: JSON.stringify({ calls: [{ name: "image_generate", arguments: JSON.stringify({ prompt: "a shop sign" }) }] }) } }]) });
  say("bridge", "tool", JSON.stringify({ success: true, image: "/srv/made/sign.png" }), t2 + 9, { callId: "b1" });
  say("bridge", "assistant", "Here it is.", t2 + 10);

  // a result with no call of its own: names nothing; a call that didn't work: what it says it made isn't shown, what it
  // was given is
  say("pic-orphan", "user", "look", t2);
  db.prepare("insert into messages (session_id, role, content, tool_call_id, tool_name, timestamp) values ('pic-orphan', 'tool', ?, 'nowhere', 'browser_vision', ?)")
    .run(JSON.stringify({ success: true, screenshot_path: "/srv/shots/orphan.png" }), t2 + 1);
  say("pic-orphan", "assistant", "Done.", t2 + 2);
  say("pic-failed", "user", "look", t2);
  say("pic-failed", "assistant", "", t2 + 1, { calls: JSON.stringify([{ id: "x1", type: "function", function: { name: "browser_vision", arguments: JSON.stringify({ question: "the page" }) } },
    { id: "x2", type: "function", function: { name: "vision_analyze", arguments: JSON.stringify({ image_url: "/srv/shots/given.png" }) } }]) });
  say("pic-failed", "tool", JSON.stringify({ success: false, error: "The page didn't load.", screenshot_path: "/srv/shots/failed.png" }), t2 + 2, { callId: "x1" });
  say("pic-failed", "tool", JSON.stringify({ success: false, error: "Busy." }), t2 + 3, { callId: "x2" });
  say("pic-failed", "assistant", "It didn't work.", t2 + 4);
  // a made step whose result is longer than the page is sent: its picture is past where the text is clipped
  say("pic-long", "user", "make it", t2);
  say("pic-long", "assistant", "", t2 + 1, { calls: call("l1", "image_generate") });
  say("pic-long", "tool", JSON.stringify({ success: true, prompt_used: "x".repeat(5000), image: "/srv/made/long.png" }), t2 + 5, { callId: "l1" });
  say("pic-long", "assistant", "Made.", t2 + 6);

  // the API server: rows as the real one returns them (content as saved, tool_calls parsed, no codex_message_items)
  hermes = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const m = /\/api\/sessions\/([^/?]+)\/messages/.exec(req.url ?? "");
    if (m) {
      // asked by a compressed chat's first id, the API answers with the chat it continued as (its session_id)
      const sid = m[1] === "bridge-first" ? "bridge" : m[1];
      const rows = db.prepare("select id, session_id, role, content, tool_calls, tool_call_id, tool_name, timestamp from messages where session_id = ? order by id").all(sid) as any[];
      return res.end(JSON.stringify({ object: "list", session_id: sid, data: rows.map((r) => ({ ...r, tool_calls: r.tool_calls ? JSON.parse(r.tool_calls) : null })) }));
    }
    if (req.url?.startsWith("/api/sessions")) return res.end(JSON.stringify({ data: db.prepare("select * from sessions order by last_activity_at desc").all() }));
    res.end("{}");
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  srv = await start(box, { BWOS_HERMES_HOME: home, HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); db?.close(); });

test("history shows what she said between tool calls where Discord did, though Hermes keeps it only in codex_message_items", async () => {
  const m = (await api.get("/os/api/comms/default/sessions/done/messages")).data;
  assert.equal(m.length, 2);
  const a = m[1];
  assert.deepEqual(a.notes, ["Checking the pool first.", "Pool's fine. Now the SMART data.", "One last look."]);
  assert.deepEqual(a.order, ["n", "t", "n", "t", "n"]);
  assert.deepEqual(a.tools.map((t: any) => t.output), ["pool ONLINE", "3 disks PASSED"]);
  assert.equal(a.content, "All three disks are healthy.");
  assert.equal(a.pending, undefined, "a finished reply isn't still going");
});

test("history gives a finished reply how long it took, and each step its time, from Hermes' row times; a failed step says so", async () => {
  const [, a] = (await api.get("/os/api/comms/default/sessions/timed/messages")).data;
  assert.equal(a.seconds, 20.68, "from the owner's message to the reply's last row: 'Worked for 21 s · 2 steps'");
  assert.deepEqual(a.tools.map((t: any) => [t.name, t.seconds, t.state]), [["vision_analyze", undefined, "done"], ["terminal", undefined, "done"]],
    "two calls from one row: no step gets a time of its own; an exit code of 1 alone is a step that worked");
  const one = (await api.get("/os/api/comms/default/sessions/one/messages")).data[1];
  assert.deepEqual(one.tools.map((t: any) => [t.name, t.seconds, t.state]), [["terminal", 4.5, "failed"], ["send_message", 2, "failed"]],
    "one call a row: its own time; the tool's own error (an error and no output, success false) is a step that didn't work");
  const done = (await api.get("/os/api/comms/default/sessions/done/messages")).data[1];
  assert.equal(done.seconds, 5);
  assert.deepEqual(done.tools.map((t: any) => t.seconds), [1, 1]);
  assert.equal((await api.get("/os/api/comms/default/sessions/going/messages")).data.at(-1).seconds, undefined, "a reply still being written has no total yet");
  const dead = (await api.get("/os/api/comms/default/sessions/dead/messages")).data.at(-1);
  assert.equal(dead.tools[0].state, "done", "a turn that died long ago has nothing under way");
  const under = (await api.get("/os/api/comms/default/sessions/under/messages")).data.at(-1);
  assert.equal(under.pending, true);
  assert.deepEqual(under.tools.map((t: any) => t.state), ["done", "running"], "the call with no result yet is the step under way");
  const odd = (await api.get("/os/api/comms/default/sessions/odd/messages")).data[1];
  assert.equal(odd.seconds, undefined, "more than a day: left off");
  assert.equal(odd.tools[0].seconds, undefined, "a result before its call: left off");
  assert.equal(odd.tools[0].state, "done", "exit code 0 worked");
});

test("a call through Hermes' tool bridge shows as the call inside it: its name and what went in", async () => {
  const [, a] = (await api.get("/os/api/comms/default/sessions/bridge/messages")).data;
  assert.deepEqual(a.tools.map((t: any) => [t.name, t.args, t.state]), [["image_generate", { prompt: "a shop sign" }, "done"]]);
});

test("a bridged step's picture: the history carries it, and the picture route finds it by its call, though its result row has no name", async () => {
  const [, a] = (await api.get("/os/api/comms/default/sessions/bridge/messages")).data;
  assert.deepEqual(a.tools[0].pics, { files: ["/srv/made/sign.png"], links: [], made: ["/srv/made/sign.png"] });
  assert.equal(a.tools[0].chat, undefined, "asked by its own id: no other chat to name");
  // the route reads Hermes' own database: the result row (no tool_name) is paired with its call by id
  const check = (await api.get(`/os/api/comms/default/sessions/bridge/step-picture?check=1&path=${encodeURIComponent("/srv/made/sign.png")}`)).data;
  assert.equal(check.state, "gone", "in this chat's steps (not hidden); the made-up file just isn't there");
  // asked by a compressed chat's first id: the pictures name the chat the history resolved to
  const [, b] = (await api.get("/os/api/comms/default/sessions/bridge-first/messages")).data;
  assert.equal(b.tools[0].chat, "bridge");
});

test("history: a result with no call of its own names no picture; a failed call's own picture isn't shown, what it was given is", async () => {
  const [, a] = (await api.get("/os/api/comms/default/sessions/pic-orphan/messages")).data;
  assert.equal(a.tools.length, 1);
  assert.equal(a.tools[0].pics, undefined);
  const [, b] = (await api.get("/os/api/comms/default/sessions/pic-failed/messages")).data;
  assert.deepEqual(b.tools.map((t: any) => [t.state, t.pics ?? null]), [["failed", null], ["failed", { files: ["/srv/shots/given.png"], links: [] }]]);
});

test("history: a made step's picture is read from its whole result, though what the page is sent of it is clipped before the picture", async () => {
  const [, a] = (await api.get("/os/api/comms/default/sessions/pic-long/messages")).data;
  assert.ok(/more characters\)$/.test(a.tools[0].output) && !a.tools[0].output.includes("long.png"), "the page's copy stops short of the picture");
  assert.deepEqual(a.tools[0].pics, { files: ["/srv/made/long.png"], links: [], made: ["/srv/made/long.png"] });
});

test("a reply still being written is marked pending, so Crew keeps following it; one that died mid-tool long ago isn't", async () => {
  const going = (await api.get("/os/api/comms/default/sessions/going/messages")).data;
  assert.equal(going.at(-1).pending, true);
  assert.deepEqual(going.at(-1).notes, ["Looking in Finance."]);
  assert.equal(going.at(-1).content, "");
  const dead = (await api.get("/os/api/comms/default/sessions/dead/messages")).data;
  assert.equal(dead.at(-1).pending, undefined);
});

test("a Crew chat on screen hears each new step about a second after Hermes saves it; other chats don't", async () => {
  const mine = await sse(`${box.base}/os/api/notify/stream?tab=livetab01`, { cookie: `bwos=${TOKEN}` });
  const other = await sse(`${box.base}/os/api/notify/stream?tab=livetab02`, { cookie: `bwos=${TOKEN}` });
  await until(() => mine.events.length + other.events.length, (n) => n >= 2); // both said hello
  assert.equal((await api.post("/os/api/notify/presence", { tab: "livetab01", focused: false, where: "comms:default:going" })).data.ok, true);
  assert.equal((await api.post("/os/api/notify/presence", { tab: "livetab02", focused: true, where: "comms:default:done" })).data.ok, true);
  const crew = (t: Pick<Tab, "events">, sid: string) => t.events.filter((e) => e.event === "crew" && e.data.session === sid);
  await until(() => crew(mine, "going").length, (n) => n === 1); // the first look tells too (a row may have landed while it loaded)
  const poll = await crewLive();
  assert.equal(poll.everyMs, 1000, "Crew live looks once a second");
  await passes(poll.runsDone + 2);
  assert.equal(crew((await heard(mine))[0], "going").length, 1, "nothing new saved: two more looks tell nothing");

  say("going", "assistant", "Found it: INV-0042, paid on the 3rd.", now(), { codex: items(["final_answer", "Found it: INV-0042, paid on the 3rd."]) });
  // Every look that starts after this point sees the new row, so the tab must have been told by the end of the next one.
  // A slower path (the chat list's 3 s pace, a later look) would only tell it a pass or more after that.
  const next = (await crewLive()).runsDone + 1;
  await passes(next);
  const [m, o] = await heard(mine, other);
  assert.equal(crew(m, "going").length, 2, `told on the first look after the save (pass ${next})`);
  assert.deepEqual(crew(m, "going")[1].data, { profile: "default", session: "going" });
  assert.equal(crew(o, "going").length, 0, "a tab showing another chat isn't told about this one");
  await until(() => mine.events.filter((e) => e.event === "crew-sessions").length, (n) => n >= 1, 5000); // its chat list moved
  const after = (await api.get("/os/api/comms/default/sessions/going/messages")).data.at(-1);
  assert.equal(after.content, "Found it: INV-0042, paid on the 3rd.");
  assert.equal(after.pending, undefined, "the answer landed: following can stop");
  mine.close(); other.close();
});

test("the owner's files are tiles only for what the OS's own upload took in, in a chat started here; anything else stays text", async () => {
  const files = async (sid: string) => (await api.get(`/os/api/comms/default/sessions/${sid}/messages`)).data.find((m: any) => m.role === "user");
  const here = await files("files-here");
  assert.deepEqual(here.files?.map((f: any) => [f.name, f.type, f.size]), [["shelf.png", "image", "1 KB"], ["sheet.csv", "file", "1 KB"]]);
  assert.match(here.content, /\[Files from Bruce/, "the text itself is unchanged");
  assert.equal((await files("files-away")).files, undefined, "a chat that came in from Discord: never");
  assert.equal((await files("files-out")).files, undefined, "a path outside the upload folder: the whole block stays text");
  assert.equal((await files("files-link")).files, undefined, "a link in the folder that leads out: text");
  // every kind the composer writes (the upload's own kind: image, doc, video…) counts; only a picture is drawn as one
  assert.deepEqual((await files("files-kinds")).files?.map((f: any) => [f.name, f.type]), [["shelf.png", "image"], ["quote.pdf", "file"], ["walkthrough.mp4", "file"]]);
  // the file at the path now has to be the one the message sent: its size, and not written after the message
  assert.equal((await files("files-later")).files, undefined, "a file written there after the message isn't the one it sent: text");
  assert.equal((await files("files-size")).files, undefined, "a size other than the block's: text");
  assert.deepEqual((await files("files-settle")).files?.map((f: any) => f.name), ["settling.png"], "a share setting the time a moment late is still the file");
});

test("the files field is the Crew history route's alone: the phone line, search, rooms and exports read comms.messages without it", () => {
  const root = join(import.meta.dirname, "..", "server");
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.ts$/.test(e.name) && e.name !== "chat-files.ts" && /markOwnerFiles\(/.test(readFileSync(p, "utf8"))) callers.push(p.slice(root.length + 1));
    }
  };
  walk(root);
  assert.deepEqual(callers, ["index.ts"]);
  const index = readFileSync(join(root, "index.ts"), "utf8");
  const route = index.slice(index.indexOf('on("GET", "/os/api/comms/:profile/sessions/:id/messages"'));
  assert.match(route.slice(0, 400), /markOwnerFiles\(p, sid, turns\)/, "called in the history route");
  assert.equal(index.match(/markOwnerFiles\(/g)?.length, 1);
  assert.doesNotMatch(readFileSync(join(root, "comms.ts"), "utf8"), /\.files\s*=/, "comms.messageTurns never sets it");
});
