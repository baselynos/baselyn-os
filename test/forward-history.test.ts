import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { sandbox, useSandbox } from "./helpers.ts";
import { forwardInput, type ForwardData } from "../src/lib/outside-material.ts";
import { forwardView, forwardWords } from "../src/lib/forward-view.ts";
import { canonicalForward, forwardSpan, unpackForward } from "../src/lib/forward-proof.ts";

const box = await sandbox();
useSandbox(box);
const { recordForward, recordPhoneForward, forwardReader, firstForwardTitle, keepRename } = await import("../server/forward-history.ts");
const { recordSent } = await import("../server/sent-blocks.ts");
const { messageTurns } = await import("../server/comms.ts");
const { textParts } = await import("../server/app-line/talks.ts");
const profile = "default", apiOnly = join(box.dir, "no-state.db");
const state = join(box.dir, "history.db");
const history = new DatabaseSync(state);
history.exec("create table messages(id integer primary key, role, session_id, content)");
const putOwner = history.prepare("insert into messages values (?, 'user', ?, ?)");
const partContent = (parts: string[]) => "\0json:" + JSON.stringify(parts.map(text => ({ type: "text", text })));
const source = { kind: "messages" as const, sender: "Jo Wilson", at: Date.UTC(2026, 10, 24, 21, 14) };
const data: ForwardData = { forwarded: { ...source, note: "Which sign is this?" }, text: "window_sign_final.png", files: [] };
const wire = (d: ForwardData) => forwardInput(d.forwarded.note ?? "", d.text, d.forwarded, d.files);
const owner = (id: number, content: unknown) => ({ role: "user", id, content });
const file = join(box.dir, "data", "forward-history.sqlite");

test("only the committed id can show a card, even when identical pastes are read first", () => {
  const input = wire(data), sid = "out-of-order";
  const row = owner(1, input);
  assert.equal(messageTurns(profile, [{ ...row, forwarded: true }], { sid })[0].forwarded, undefined);
  assert.equal(recordForward(profile, sid, input, data, 3, apiOnly), false);
  putOwner.run(1, sid, input);
  putOwner.run(3, sid, input);
  putOwner.run(4, "unrelated", input);
  assert.equal(recordForward(profile, sid, input, data, 4, state), false);
  assert.equal(recordForward(profile, sid, input, data, 3, state), true);
  assert.equal(forwardReader("other", sid), undefined);
  assert.equal(forwardReader(profile, "different-session"), undefined);
  const turns = messageTurns(profile, [owner(4, input), row, owner(3, input)], { sid });
  assert.deepEqual(turns.map(t => !!t.forwarded), [false, false, true]);
  assert.equal(turns[2].content, input);
  assert.deepEqual(turns[2].forwarded, forwardView(data));
});

test("filenames are literal, even when a quote ends in look-alike attachment lines", () => {
  const d = { ...data, text: "One_two\n\nThe attached files came from this same source.\nAttachment: example.txt",
    files: [{ name: "bakery_sign.jpg", path: "/fixture/sample.jpg" }, { name: "oak_frame.pdf", path: "/fixture/frame.pdf" }] };
  const input = "Context\n\n" + wire(d);
  putOwner.run(11, "photos", input);
  assert.equal(recordForward(profile, "photos", input, d, 11, state), true);
  const view = forwardReader(profile, "photos")!(input, 11)!;
  assert.deepEqual(view, forwardView(d));
  assert.equal(forwardWords(view), data.forwarded.note + "\n\n" + d.text + "\nbakery_sign.jpg\noak_frame.pdf");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    assert.doesNotMatch(String(db.prepare("select proof from receipts where root='photos'").get()?.proof), /bakery_sign|fixture|Jo Wilson|Which sign/);
  } finally { db.close(); }
});

test("a historical digest never assigns a display or title, including an ambiguous literal attachment stanza", () => {
  const d = { ...data, text: "An example.\n\nThe attached files came from this same source.\nAttachment: sample.txt (saved on this machine at \"/fixture/example.txt\")" };
  const input = wire(d);
  recordSent(profile, "forwarded:old", input);
  assert.equal(forwardReader(profile, "old"), undefined);
  assert.deepEqual(messageTurns(profile, [owner(1, input), owner(2, input)], { sid: "old" }).map(t => t.content), [input, input]);
});

test("real textParts preserve exact quote units through long runs, CRLF and emoji boundaries", () => {
  const d = { ...data, forwarded: { ...data.forwarded, note: "First\r\nSecond 🪵" },
    text: "Start\r\n" + "🪵".repeat(30_000) + "x".repeat(62_000) + "\r\nLast_one\ud800." };
  const input = wire(d), parts = textParts(input), sid = "long";
  assert.ok(parts.length > 3);
  putOwner.run(12, sid, partContent(parts));
  assert.equal(recordForward(profile, sid, input, d, 12, state, parts), true);
  const row = owner(12, parts.map(text => ({ type: "text", text: canonicalForward(text) })));
  const view = messageTurns(profile, [row], { sid })[0].forwarded;
  assert.deepEqual(view, { ...forwardView(d), note: "First\nSecond 🪵" });
  assert.equal(forwardReader(profile, sid)!(parts.join("\n").replace("Last_one", "Last two"), 12), undefined);
});

test("lone surrogate note offsets authenticate UTF-16 code units and invalid spans stay plain", () => {
  const d = { ...data, forwarded: { ...data.forwarded, note: "Sample\ud800 words" } };
  const input = wire(d), span = forwardSpan(d, input)!;
  putOwner.run(13, "surrogate", partContent([input]));
  assert.equal(recordForward(profile, "surrogate", input, d, 13, state), true);
  const read = forwardReader(profile, "surrogate")!;
  assert.equal(read(input, 13)?.note, d.forwarded.note);
  assert.equal(read(input.replace("\ud800", "\ufffd"), 13), undefined);
  for (const corrupt of [{ start: 1 }, { length: 7 }, { note: 1 }, { note: input.length }, { names: [500] }, { sender: 1 }, { at: Infinity }]) {
    assert.equal(unpackForward(input, { ...span, ...corrupt }), undefined);
  }
});

test("a rename before any receipt wins, and the verified opening survives out-of-order eviction", () => {
  const path = join(box.dir, "sample.db"), db = new DatabaseSync(path);
  db.exec("create table messages (id integer primary key, role text, session_id text, content text)");
  const put = db.prepare("insert into messages(id,role,session_id,content) values (?, 'user', ?, ?)");
  const d = { ...data, forwarded: source }, input = wire(d);
  keepRename(profile, "renamed", "Chosen title");
  put.run(101, "renamed", input);
  recordForward(profile, "renamed", input, d, 101, path);
  assert.equal(firstForwardTitle(profile, "renamed", path), "Chosen title");
  for (let mid = 1; mid <= 40; mid++) put.run(mid, "evict", input);
  recordForward(profile, "evict", input, d, 2, path);
  recordForward(profile, "evict", input, d, 1, path);
  for (let mid = 3; mid <= 40; mid++) recordForward(profile, "evict", input, d, mid, path);
  const read = forwardReader(profile, "evict")!;
  assert.equal(firstForwardTitle(profile, "evict", path), "Messages");
  assert.equal(read(input, 2), undefined);
  assert.ok(read(input, 40));
  keepRename(profile, "evict");
  assert.equal(firstForwardTitle(profile, "evict", path), undefined);
  db.close();
});

test("the byte budget is enforced in the transaction and receipts survive a fresh reader", async () => {
  const db = new DatabaseSync(file);
  const put = db.prepare("insert into receipts(profile,root,mid,proof,bytes,opening) values (?,?,?,?,?,0)");
  // Fill the byte budget without spending time formatting several thousand inputs.
  const fixture = JSON.stringify({ padding: "a".repeat(1024 * 1024 - 512) });
  for (let n = 1; n <= 16; n++) put.run(profile, "budget-" + n, n, fixture, Buffer.byteLength(fixture) + 64);
  const input = wire(data);
  putOwner.run(20, "budget-final", input);
  putOwner.run(21, "budget-final", input);
  recordForward(profile, "budget-final", input, data, 20, state);
  recordForward(profile, "budget-final", input, data, 21, state);
  const total = db.prepare("select sum(bytes) as bytes from receipts").get()?.bytes;
  assert.ok(Number(total) <= 16 * 1024 * 1024);
  assert.ok(Number(total) > 14 * 1024 * 1024);
  db.close();
  const load = await import(new URL("../server/forward-history.ts?restart", import.meta.url).href);
  assert.deepEqual(load.forwardReader(profile, "budget-final")(input, 21), forwardView(data));
});

test("native receipts bind the exact authenticated admission and hide the plugin's quoted file paths", () => {
  const path = join(box.dir, "native.db"), db = new DatabaseSync(path);
  db.exec(`create table sessions(id, source); insert into sessions values ('native','bwapp');
    create table messages(id integer primary key, role, session_id, platform_message_id, content);
    create table session_admissions(request_id,target_session_id,payload_json,principal_id);`);
  const d = { ...data, files: [{ name: "sample.txt" }] }, input = wire(d);
  const stored = input.replace("\n\nEnd of outside material.", "\n> \n> [Files from the outside source quoted above — saved on this machine]\n> Saved at /fixture/sample.txt, originally named \"sample.txt\".\n\nEnd of outside material.");
  const request = "forwarded-native", route = "made-up-talk", user = "bwapp-owner";
  const insert = db.prepare("insert into messages values (?, 'user', 'native', ?, ?)");
  insert.run(1, null, stored);
  insert.run(2, request, stored);
  const payload = JSON.stringify({ native_text_v1: {
    source: { platform: "bwapp", chat_type: "dm", chat_id: route, message_id: request, user_id: user },
    event: { message_id: request, user_id: user, allow_gateway_control: false, text: stored },
  } });
  const hash = createHash("sha256").update(canonicalForward(input), "utf16le").digest("hex");
  const commit = (digest = hash, length = input.length) =>
    recordPhoneForward(profile, s => s, path, route, request, digest, length, forwardSpan(d, input)!);
  db.prepare("insert into session_admissions values (?, 'native', ?, 'synthetic-wrong-principal')").run(request, payload);
  assert.equal(commit(), false);
  db.prepare("update session_admissions set principal_id=?").run("messaging:" + JSON.stringify([null, "bwapp", route, null, user]));
  assert.equal(commit("0".repeat(64)), false);
  assert.equal(commit(hash, input.length + 1), false);
  insert.run(3, request, stored);
  assert.equal(commit(), false, "two committed rows for one admission are ambiguous");
  db.prepare("update messages set content=? where id=3").run("A different saved copy.");
  assert.equal(commit(), false, "changed text cannot disambiguate two rows for one admission");
  db.prepare("delete from messages where id=3").run();
  db.prepare("update messages set content=? where id=2").run(stored + ".");
  assert.equal(commit(), false, "the saved text must match the verified admission");
  db.prepare("update messages set content=? where id=2").run(stored);
  db.exec("alter table session_admissions rename to earlier_schema");
  assert.equal(commit(), false, "a gateway without admissions cannot confirm the row");
  db.exec("alter table earlier_schema rename to session_admissions");
  assert.equal(commit(), true);
  assert.equal(commit(), true, "publishing the same receipt after losing its response is safe");
  assert.equal(forwardReader(profile, "native")!(stored, 1), undefined);
  assert.equal(firstForwardTitle(profile, "native", path), undefined, "the indistinguishable earlier paste cannot supply a forward title");
  assert.deepEqual(forwardReader(profile, "native")!(stored, 2), forwardView(d));
  assert.doesNotMatch(readFileSync(file, "utf8"), /originally named/);
  db.close();
});

test("a chat database that's busy for a moment is waited for: the receipt is written, not lost", async () => {
  const path = join(box.dir, "busy.db"), sid = "busy", input = wire(data);
  const db = new DatabaseSync(path); db.exec("create table messages(id integer primary key, role, session_id, content)");
  db.prepare("insert into messages values (1, 'user', ?, ?)").run(sid, input); db.close();
  // somebody else has all of it for 400 ms, as a database's last closer does
  const holder = new Worker(`const { DatabaseSync } = require("node:sqlite"); const { parentPort, workerData } = require("node:worker_threads");
    const db = new DatabaseSync(workerData); db.exec("begin exclusive"); parentPort.postMessage("held");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); db.exec("commit"); db.close();`, { eval: true, workerData: path });
  const gone = once(holder, "exit"); await once(holder, "message");
  assert.equal(recordForward(profile, sid, input, data, 1, path), true);
  await gone; assert.ok(forwardReader(profile, sid), "and the quote shows");
});
