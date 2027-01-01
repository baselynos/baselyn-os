// The chat note (server/chat-note.ts): a short block the OS puts in front of the owner's message in a Crew chat so the
// agent knows it's in the OS's chat window and what that window draws. Against the real server and a stand-in Hermes:
// a new chat's first message carries it and the next doesn't; a chat already running gets it once; a new version (a
// record left by an older wording) gets it once more; a compressed chat gets it once more; a project chat gets the brief
// and the note; and the owner never sees it as if they'd typed it (history, the export, the project's saved transcript).
// The phone line never adds it (test/app-line.test.ts), and the Crew search index never holds it (test/crew-search.test.ts).
// Also: only the exact note comes off (a look-alike is the owner's text), the brief only by its shape and place, a
// message sent with a picture (serialized parts) loses them too, a chat titled from a block counts as untitled, the
// note is recorded only once Hermes finished the turn, two sends at once carry it once, and the record is kept safely.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { blockHash, noteText, noteTexts, storedWords, stripBlocks, stripBlocksIn, blockTitle } from "../server/chat-blocks.ts";

const NAMES = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" } as const;
const NOTES = noteTexts(NAMES), NOTE = noteText(3, NAMES);

const KEY = "hermes-default-" + "d".repeat(24);
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, hermes: Server, biz = "";
const H = { n: 0, sent: [] as { id: string; input: string }[], history: {} as Record<string, any[]>, continuation: {} as Record<string, string>,
  titles: {} as Record<string, string>, fail: new Set<string>(), hold: null as Promise<void> | null };
const HEAD = /^\[About this chat — from Bruce Works OS\]\n/;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(fn: () => T, ok: (v: T) => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`timed out; last: ${JSON.stringify(v).slice(0, 300)}`); await sleep(60); }
};

before(async () => {
  hermes = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      const json = (v: unknown) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
      const url = new URL(req.url!, "http://x");
      if (url.pathname === "/api/sessions" && req.method === "POST") { const id = `chat_${++H.n}`; H.history[id] = []; return json({ session: { id } }); }
      if (url.pathname === "/api/sessions") return json({ sessions: Object.keys(H.history).map((id) => ({ id, title: H.titles[id] ?? null, source: "api_server", started_at: 1 })) });
      const msgs = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
      if (msgs) return json({ messages: H.history[decodeURIComponent(msgs[1])] ?? [] });
      const chat = url.pathname.match(/^\/api\/sessions\/([^/]+)\/chat\/stream$/);
      if (!chat) return json({});
      const id = decodeURIComponent(chat[1]), input = JSON.parse(b).input;
      H.sent.push({ id, input });
      if (H.fail.has(id)) { // Hermes turned the run down before it took the turn
        res.writeHead(200, { "content-type": "text/event-stream" });
        return res.end(`event: run.failed\ndata: ${JSON.stringify({ error: { message: "busy" } })}\n\n`);
      }
      const h = (H.history[id] ??= []), t = Date.now() / 1000;
      h.push({ role: "user", content: input, timestamp: t }, { role: "assistant", content: "Got it.", timestamp: t + 1 });
      // a compressed chat: Hermes finishes the run in its continuation and says so in run.completed
      const done = { session_id: H.continuation[id] ?? id, usage: { input_tokens: 10 } };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: run.started\ndata: {"run_id":"r1"}\n\n`);
      void (H.hold ?? Promise.resolve()).then(() => res.end([["assistant.delta", { delta: "Got it." }], ["run.completed", done], ["done", {}]]
        .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join("")));
    });
  });
  await new Promise<void>((r) => hermes.listen(0, "127.0.0.1", () => r()));
  box = await sandbox();
  biz = join(box.dir, "nas", "Bruce", "20 - Business");
  mkdirSync(join(biz, "Garden Shed"), { recursive: true });
  configure(box, (c) => {
    c.hermes = { api: `http://127.0.0.1:${(hermes.address() as any).port}`, profiles: [{ id: "default", name: "Mira" }] };
    c.projects = { roots: [{ path: biz, kind: "mine" }] };
  });
  // what an OS that ran an older wording of the note left behind: one chat has that version, one has the current one
  mkdirSync(join(box.dir, "data"), { recursive: true });
  const NOTE_VERSION = Number(readFileSync(join(import.meta.dirname, "..", "server", "chat-note.ts"), "utf8").match(/NOTE_VERSION = (\d+)/)![1]);
  writeFileSync(join(box.dir, "data", "chat-notes.json"), JSON.stringify({
    "default/older_1": { v: NOTE_VERSION - 1, at: Date.now() - 60_000 }, "default/current_1": { v: NOTE_VERSION, at: Date.now() - 60_000 },
    // and entries that aren't a record's shape: as if they weren't there
    "default/bad_1": { v: String(NOTE_VERSION), at: "yesterday" }, "default/bad_2": "junk", "default/bad_3": [NOTE_VERSION],
  }));
  srv = await start(box, { HERMES_KEY_DEFAULT: KEY });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); hermes?.close(); if (box) rmSync(box.dir, { recursive: true, force: true }); });

async function say(sid: string, input: string) {
  const r = await api.raw("POST", `/os/api/comms/default/sessions/${encodeURIComponent(sid)}/stream`, { input });
  assert.equal(r.status, 200, String(r.data));
  return H.sent.at(-1)!.input;
}

test("a new chat: the first message carries the note, the second doesn't; history shows only the owner's words", async () => {
  const sid = (await api.post("/os/api/comms/default/sessions")).data.id;
  const first = await say(sid, "How do I frame a shed door?");
  assert.match(first, HEAD, "the note opens the first message");
  assert.ok(first.endsWith("[End of chat note]\n\nHow do I frame a shed door?"), "then the owner's words, untouched");
  for (const w of ["Bruce reads this in the Bruce Works OS chat window", "MEDIA:/absolute/path/page.html", "CHOICE: <answer>", "```draft",
    "An unstyled page shows black on white."]) assert.ok(first.includes(w), w);
  assert.ok(first.startsWith(`${NOTE}\n\n`), "exactly the note this OS writes");
  assert.match(first, /CHOICE: <answer>[^\n]+Baselyn app/);
  const words = first.slice(0, first.indexOf("[End of chat note]")).split(/\s+/).length;
  assert.ok(words < 200, `short enough that every chat can pay for it (${words} words)`);
  assert.equal(await say(sid, "And the hinges?"), "And the hinges?", "sent once");

  const hist = (await api.get(`/os/api/comms/default/sessions/${sid}/messages`)).data;
  assert.deepEqual(hist.map((m: any) => [m.role, m.content, !!m.note]), [
    ["user", "How do I frame a shed door?", true], ["assistant", "Got it.", false], ["user", "And the hinges?", false], ["assistant", "Got it.", false]]);
  assert.ok(!JSON.stringify(hist).includes("About this chat"), "nothing of the note in what the chat reads");
  const ex = (await api.get(`/os/api/comms/default/sessions/${sid}/markdown`)).data;
  assert.ok(ex.markdown.includes("How do I frame a shed door?") && !ex.markdown.includes("About this chat") && !ex.markdown.includes("End of chat note"), "the export never has it");
});

test("a chat already running gets it once; a new version of the note goes once more; the current version isn't repeated", async () => {
  H.history.running_1 = [{ role: "user", content: "an old question", timestamp: 1 }, { role: "assistant", content: "an old answer", timestamp: 2 }];
  assert.match(await say("running_1", "next thing"), HEAD, "a long chat that never had it gets it on its next message");
  assert.equal(await say("running_1", "and after"), "and after");
  assert.match(await say("older_1", "after the wording changed"), HEAD, "a chat that had an older version gets the new one");
  assert.equal(await say("older_1", "then"), "then");
  assert.equal(await say("current_1", "nothing new"), "nothing new", "a chat with this version doesn't get it again");
  const file = join(box.dir, "data", "chat-notes.json");
  assert.equal(statSync(file).mode & 0o777, 0o600, "the record is private");
  const rec = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(rec["default/running_1"] && rec["default/older_1"].v === rec["default/current_1"].v);
  assert.ok(!readFileSync(file, "utf8").includes("next thing"), "it records versions, never chat text");
});

test("after Hermes compresses a chat, the next message carries the note once more", async () => {
  H.history.comp_1 = [];
  assert.match(await say("comp_1", "one"), HEAD);
  H.continuation.comp_1 = "comp_1_cont"; // this turn is the one Hermes compressed
  assert.equal(await say("comp_1", "two"), "two");
  assert.match(await say("comp_1", "three"), HEAD, "the summary may have lost it: sent again");
  assert.equal(await say("comp_1", "four"), "four", "later turns in the same continuation aren't new compressions");
});

test("a project chat gets the brief, where we left off, then the note; its saved transcript has none of them", async () => {
  const r = await api.post("/os/api/projects/garden-shed/chats", { profile: "default" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sid = r.data.id;
  const sent = await say(sid, "Price the lumber");
  assert.match(sent, /^\[Project brief — from Bruce Works OS\]\n[\s\S]*\[End of project brief\]\n\n\[Where we left off — from Bruce Works OS\]\n[\s\S]*\[End of where we left off\]\n\n\[About this chat — from Bruce Works OS\]\n[\s\S]*\[End of chat note\]\n\nPrice the lumber$/);
  // (where we left off comes off only as a block the OS recorded sending this chat: server/sent-blocks.ts)
  const left = sent.slice(sent.indexOf("[Where we left off"), sent.indexOf("[End of where we left off]") + "[End of where we left off]".length);
  assert.deepEqual(stripBlocks(sent, { notes: NOTES, sent: new Set([blockHash(left)]) }), { text: "Price the lumber", brief: true, note: true, left: true });
  const hist = (await api.get(`/os/api/comms/default/sessions/${sid}/messages`)).data;
  assert.deepEqual([hist[0].content, hist[0].brief, hist[0].note, hist[0].left], ["Price the lumber", true, true, true]);
  const chats = join(biz, "Garden Shed", "Chats");
  const saved = () => (existsSync(chats) ? readdirSync(chats) : []).map((f) => readFileSync(join(chats, f), "utf8"));
  const [md] = await until(saved, (f) => f.length === 1 && f[0].includes("Price the lumber")); // (the file is there before its words are)
  assert.ok(md.includes("Price the lumber") && !md.includes("About this chat") && !md.includes("Project brief"), md.slice(0, 400));
  assert.equal(await say(sid, "and screws"), "and screws");
});

test("stripping: only this OS's exact note, the brief by its shape and place, nothing else touched", () => {
  const brief = "[Project brief — from Some OS]\nfacts\n[End of project brief]";
  const oldNote = noteText(1, NAMES), v2Note = noteText(2, NAMES);
  assert.notEqual(NOTE, oldNote);
  assert.notEqual(NOTE, v2Note);
  assert.deepEqual(stripBlocks(`${oldNote}\n\nhi`, { notes: NOTES }), { text: "hi", brief: false, note: true, left: false });
  assert.deepEqual(stripBlocks(`${v2Note}\n\nhi`, { notes: NOTES }), { text: "hi", brief: false, note: true, left: false });
  assert.deepEqual(stripBlocks(`${NOTE}\n\n${brief}\n\nhi`, { notes: NOTES }), { text: "hi", brief: true, note: true, left: false }, "either order");
  assert.deepEqual(stripBlocks(`${NOTE}\n\nhi`), { text: `${NOTE}\n\nhi`, brief: false, note: false, left: false }, "no notes given: none comes off");
  assert.deepEqual(stripBlocks(`hi\n\n${NOTE}`, { notes: NOTES }), { text: `hi\n\n${NOTE}`, brief: false, note: false, left: false }, "a block later in a message is the owner's text");
  // a look-alike: the right head and end lines around other words is the owner's text, all of it
  const fake = "[About this chat — from Bruce Works OS]\nmy own words\n[End of chat note]\n\nhi";
  assert.deepEqual(stripBlocks(fake, { notes: NOTES }), { text: fake, brief: false, note: false, left: false });
  assert.deepEqual(stripBlocks(`${NOTE}x\n\nhi`, { notes: NOTES }).note, false, "one character off is not the note");
  assert.deepEqual(stripBlocks(`${NOTE}${NOTE}\n\nx`, { notes: NOTES }).note, false);
  assert.deepEqual(stripBlocks(`${NOTE}\n\n${NOTE}\n\nx`, { notes: NOTES }), { text: `${NOTE}\n\nx`, brief: false, note: true, left: false }, "one of each at most");
  assert.deepEqual(stripBlocks(NOTE, { notes: NOTES }), { text: "", brief: false, note: true, left: false }, "a note with nothing after it (a picture alone)");
  // the brief: head and end lines each a whole line; a one-line message is never one; at most 30 lines
  for (const t of ["[Project brief — from X][End of project brief] hi", "[Project brief — from X] facts [End of project brief]\n\nhi",
    "[Project brief — from X]\nfacts\n[End of project brief] and my words", `[Project brief — from X]\n${"line\n".repeat(40)}[End of project brief]\n\nhi`])
    assert.deepEqual(stripBlocks(t, { notes: NOTES }), { text: t, brief: false, note: false, left: false }, t.slice(0, 50));
  assert.deepEqual(stripBlocks(`${brief}\n\nhi`, { brief: false }), { text: `${brief}\n\nhi`, brief: false, note: false, left: false }, "not where a brief can be");
  // Windows line ends: matched all the same, and taking one block off never leaves the other showing
  const crlf = (t: string) => t.replace(/\n/g, "\r\n");
  assert.deepEqual(stripBlocks(crlf(`${brief}\n\n${NOTE}\n\nhi\nthere`), { notes: NOTES }), { text: "hi\nthere", brief: true, note: true, left: false });
  assert.deepEqual(stripBlocks(`${brief}\r\r\n${NOTE}\n\nhi`, { notes: NOTES }), { text: "hi", brief: true, note: true, left: false }, "a stray \\r between them");
});

test("a message sent with a picture (serialized parts): the blocks come off its text part, the rest stays", () => {
  const img = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
  const raw = JSON.stringify([{ type: "text", text: `${NOTE}\n\nWhat is this?` }, img]);
  const got = stripBlocksIn(raw, { notes: NOTES });
  assert.deepEqual([got.note, JSON.parse(got.text)], [true, [{ type: "text", text: "What is this?" }, img]]);
  assert.deepEqual(stripBlocksIn("[not json", { notes: NOTES }), { text: "[not json", brief: false, note: false, left: false });
  assert.deepEqual(stripBlocksIn(`${NOTE}\n\nplain`, { notes: NOTES }), { text: "plain", brief: false, note: true, left: false });
});

test("a brief comes off up to its FIRST end line: the owner's words after it keep an end-marker line of their own", () => {
  const brief = "[Project brief — from Bruce Works OS]\nThis chat is for the project \"Shed\".\n[End of project brief]";
  const own = "Here is the old brief I found:\nGoal: a bigger shed\n[End of project brief]\nWhat changed since?";
  assert.deepEqual(stripBlocks(`${brief}\n\n${own}`, { notes: NOTES }), { text: own, brief: true, note: false, left: false });
  assert.deepEqual(stripBlocks(`${brief}\n\n${NOTE}\n\n${own}`, { notes: NOTES }), { text: own, brief: true, note: true, left: false }, "with the note between");
});

test("Hermes' stored form of a picture message (its sentinel, then JSON): read as its words, the blocks off its text part", () => {
  const img = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
  const stored = "\u0000json:" + JSON.stringify([{ type: "text", text: `${NOTE}\n\nWhat is this?` }, img]);
  assert.equal(storedWords(stored), `${NOTE}\n\nWhat is this?`);
  const got = stripBlocksIn(stored, { notes: NOTES });
  assert.equal(got.note, true);
  assert.ok(got.text.startsWith("\u0000json:"), "given back in the form it came in");
  assert.deepEqual(JSON.parse(got.text.slice(6)), [{ type: "text", text: "What is this?" }, img]);
  assert.equal(storedWords("\u0000json:{not parts"), "\u0000json:{not parts", "anything else is left as it is");
  assert.equal(storedWords("plain words"), "plain words");
});

test("a title Hermes made from a block is no title", () => {
  for (const t of ["[About this chat — from Bruce Works OS]", "About this chat — from Bruce Works OS Bruce reads this", "[Project brief — from Bruce Works OS] This chat is for", " [project brief"])
    assert.equal(blockTitle(t), true, t);
  for (const t of ["Project brief for the Acme bid", "About this chat app", "Shed plan", null, ""]) assert.equal(blockTitle(t), false, String(t));
});

test("the chat's own history, export and list: a picture message loses the note; a look-alike and a later brief stay the owner's", async () => {
  const img = { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } };
  const fake = "[About this chat — from Bruce Works OS]\nmy own words\n[End of chat note]";
  const brief = "[Project brief — from Bruce Works OS]\nfacts\n[End of project brief]";
  H.history.parts_1 = [
    { id: 1, role: "user", content: JSON.stringify([{ type: "text", text: `${NOTE}\n\nWhat is this?` }, img]), timestamp: 1 },
    { id: 2, role: "assistant", content: "A shed.", timestamp: 2 },
    { id: 3, role: "user", content: fake, timestamp: 3 },
    { id: 4, role: "assistant", content: "ok", timestamp: 4 },
    { id: 5, role: "user", content: `${brief}\n\nnot a project chat`, timestamp: 5 },
  ];
  // a project brief, and then the owner's own words with an end-marker line in them: only the brief comes off
  const own = "Here is the old brief I found:\nGoal: a bigger shed\n[End of project brief]\nWhat changed since?";
  H.history.swallow_1 = [{ id: 1, role: "user", content: `${brief}\n\n${own}`, timestamp: 1 }, { id: 2, role: "assistant", content: "ok", timestamp: 2 }];
  const sw = (await api.get("/os/api/comms/default/sessions/swallow_1/messages")).data;
  assert.deepEqual([sw[0].content, sw[0].brief], [own, true], "history keeps every word after the brief's own end line");
  assert.ok((await api.get("/os/api/comms/default/sessions/swallow_1/markdown")).data.markdown.includes("Goal: a bigger shed\n[End of project brief]\nWhat changed since?"), "and so does the export");
  H.titles.parts_1 = "[About this chat — from Bruce Works OS] Bruce reads this in the";
  const hist = (await api.get("/os/api/comms/default/sessions/parts_1/messages")).data;
  assert.equal(hist[0].note, true);
  assert.deepEqual(JSON.parse(hist[0].content), [{ type: "text", text: "What is this?" }, img]);
  assert.deepEqual([hist[2].content, !!hist[2].note], [fake, false], "a look-alike is the owner's text");
  assert.deepEqual([hist[4].content, !!hist[4].brief], [`${brief}\n\nnot a project chat`, false], "a brief-shaped later message in an ordinary chat is the owner's");
  const list = (await api.get("/os/api/comms/default/sessions")).data;
  assert.equal(list.find((x: any) => x.id === "parts_1").title, null, "a title made from the note is no title");
  const ex = (await api.get("/os/api/comms/default/sessions/parts_1/markdown")).data;
  assert.ok(!ex.markdown.includes("End of chat note\n") && !ex.markdown.includes("Bruce reads this in the"), "the export has neither the note nor that title");
  assert.match(ex.name, / — Chat\.md$/, "the export is named as an untitled chat");
});

test("the note is recorded only once Hermes finished the turn: a turn Hermes turned down leaves it to go again", async () => {
  H.history.fail_1 = [];
  H.fail.add("fail_1");
  assert.match(await say("fail_1", "one"), HEAD);
  H.fail.delete("fail_1");
  assert.match(await say("fail_1", "two"), HEAD, "the turn that carried it failed: the next one carries it");
  assert.equal(await say("fail_1", "three"), "three", "then it's recorded");
});

test("two sends at once to a chat that needs the note: only one carries it", async () => {
  H.history.pair_1 = [];
  let release!: () => void;
  H.hold = new Promise<void>((r) => (release = r));
  const before = H.sent.length;
  const a = api.raw("POST", "/os/api/comms/default/sessions/pair_1/stream", { input: "first" });
  const b = api.raw("POST", "/os/api/comms/default/sessions/pair_1/stream", { input: "second" });
  await until(() => H.sent.length - before, (n) => n === 2);
  release(); H.hold = null;
  await Promise.all([a, b]);
  const both = H.sent.slice(before).map((x) => x.input);
  assert.equal(both.filter((x) => HEAD.test(x)).length, 1, JSON.stringify(both.map((x) => x.slice(-12))));
  assert.equal(await say("pair_1", "third"), "third");
});

test("the record: written through a fresh private file, and anything malformed counts as no record", async () => {
  const dir = join(box.dir, "data"), file = join(dir, "chat-notes.json");
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("chat-notes.json.")), [], "no temporary file left behind");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  for (const id of ["bad_1", "bad_2", "bad_3"]) { H.history[id] = []; assert.match(await say(id, "hello"), HEAD, `${id}: a malformed entry is no record`); }
  const rec = JSON.parse(readFileSync(file, "utf8"));
  for (const [k, v] of Object.entries<any>(rec)) assert.ok(Number.isFinite(v.v) && Number.isFinite(v.at), k);
  assert.deepEqual(readdirSync(dir).filter((f) => f.startsWith("chat-notes.json.")), [], "still none left behind");
});
