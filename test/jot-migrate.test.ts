// Jot's database move from the first version (4de0dc9, user_version 0) to v2: a jot.sqlite made with the old schema,
// with rows of every kind, is opened by the new server. Nothing is lost, every kind keeps working, a copy is kept first.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const KEY = "bwj_" + "k".repeat(32);
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const soon = new Date(Date.now() + 3600_000).toISOString();

before(async () => {
  box = await sandbox();
  const data = join(box.dir, "data"), files = join(data, "jot-files");
  mkdirSync(files, { recursive: true });
  // the v1 schema, as shipped
  const db = new DatabaseSync(join(data, "jot.sqlite"));
  db.exec(`
    create table items (
      id text primary key, kind text not null, text text not null default '', source text not null default 'typed',
      by text not null default 'bruce', pinned integer not null default 0, done_at text,
      due_at text, remind_status text, reminded_at text, remind_error text, remind_attempts integer not null default 0,
      next_try_at text, claim text, claimed_at text,
      created_at text not null, updated_at text not null);
    create index items_kind on items(kind, created_at);
    create index items_due on items(remind_status, due_at);
    create table files (
      id text primary key, item_id text not null references items(id) on delete cascade, name text not null, stored text not null,
      type text not null, size integer not null, width integer, height integer, thumb text, created_at text not null);
    create table share_keys (
      id text primary key, name text not null, key_hash text not null unique, created_at text not null,
      last_used_at text, uses integer not null default 0, revoked_at text);
  `);
  const add = db.prepare("insert into items (id, kind, text, by, pinned, done_at, due_at, remind_status, reminded_at, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?)");
  add.run("note1", "note", "Old note", "bruce", 0, null, null, null, null, ago(50), ago(50));
  add.run("note2", "note", "Pinned note", "bruce", 1, null, null, null, null, ago(40), ago(40));
  add.run("note3", "note", "Newest note", "mira", 0, null, null, null, null, ago(30), ago(30));
  add.run("task1", "task", "Open task", "bruce", 0, null, null, null, null, ago(20), ago(20));
  add.run("task2", "task", "Done task", "bruce", 0, ago(5), null, null, null, ago(20), ago(5));
  add.run("df1", "dont-forget", "the baby's checkup form", "bruce", 0, null, null, null, null, ago(10), ago(10));
  add.run("df2", "dont-forget", "done one-off", "bruce", 0, ago(2), null, null, null, ago(10), ago(2));
  add.run("df3", "dont-forget", "Renew the SB/DVBE cert", "mira", 0, null, null, null, null, ago(9), ago(9));
  add.run("rem1", "remind", "call the bank", "bruce", 0, null, soon, "scheduled", null, ago(3), ago(3));
  add.run("rem2", "remind", "stretch", "bruce", 0, ago(1), ago(1.5), "sent", ago(1.5), ago(3), ago(1));
  add.run("clip1", "clip", "Gate code 4411#", "device:Bruce's iPhone", 0, null, null, null, null, ago(1), ago(1));
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#feb019" } }).png().toBuffer();
  writeFileSync(join(files, "f00000000001.png"), png);
  db.prepare("insert into files (id, item_id, name, stored, type, size, created_at) values (?,?,?,?,?,?,?)").run("f00000000001", "clip1", "gate.png", "f00000000001.png", "image/png", png.length, ago(1));
  db.prepare("insert into share_keys (id, name, key_hash, created_at) values (?,?,?,?)").run("key1", "Bruce's iPhone", createHash("sha256").update(KEY).digest("hex"), ago(100));
  db.close();
  srv = await start(box);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("v1 → v2: notes get board spots, done tasks are the archive, don't-forgets keep their meaning, reminders/clips/keys untouched, a copy kept", async () => {
  const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const notes = (await api.get("/os/api/jot?kind=note")).data.items;
  assert.deepEqual(notes.map((n: any) => n.id), ["note2", "note3", "note1"], "same order as before (pinned first)");
  assert.ok(notes.every((n: any) => n.board && n.board.color === "amber"));
  assert.deepEqual([notes[0].board.x, notes[0].board.y], [16, 16], "the first in the list goes top-left");
  for (let i = 0; i < notes.length; i++) for (let j = i + 1; j < notes.length; j++) assert.ok(!overlap(notes[i].board, notes[j].board));

  assert.deepEqual((await api.get("/os/api/jot?kind=task")).data.items.map((i: any) => i.id).sort(), ["df3", "task1"], "an agent's one-off don't-forget is a task now");
  assert.deepEqual((await api.get("/os/api/jot?kind=archive")).data.items.map((i: any) => i.id), ["df2", "task2"], "done tasks (and a done one-off don't-forget) are the archive");
  const df = (await api.get("/os/api/jot?kind=dont-forget")).data.items;
  assert.deepEqual(df.map((i: any) => i.id), ["df1"]);
  assert.deepEqual([df[0].daily.time, df[0].daily.days, df[0].daily.ping, df[0].daily.doneToday], [null, 127, false, false], "Bruce's open one is on his daily list");

  const rem = (await api.get("/os/api/jot?kind=remind")).data.items;
  const r1 = rem.find((i: any) => i.id === "rem1"), r2 = rem.find((i: any) => i.id === "rem2");
  assert.deepEqual([r1.remind.status, r1.dueAt, r1.doneAt], ["scheduled", soon, null]);
  assert.deepEqual([r2.remind.status, !!r2.doneAt], ["sent", true]);
  const clip = (await api.get("/os/api/jot?kind=clip")).data.items[0];
  assert.equal(clip.text, "Gate code 4411#");
  assert.equal((await fetch(box.base + clip.files[0].url, { headers: { cookie: `bwos=${TOKEN}` } })).status, 200);
  const shared = await fetch(box.base + "/os/api/jot/share", { method: "POST", body: "after the move", headers: { authorization: `Bearer ${KEY}`, "content-type": "text/plain" } });
  assert.equal(shared.status, 200, "the iPhone's share key still works");
  const c = (await api.get("/os/api/jot")).data.counts;
  assert.deepEqual([c.note, c.task, c.archive, c["dont-forget"], c.remind, c.clip], [3, 2, 2, 1, 1, 2]);

  const data = join(box.dir, "data");
  const copies = readdirSync(data).filter((f) => f.startsWith("jot.sqlite.pre-v2-"));
  assert.equal(copies.length, 1, "a copy of the old database is kept");
  assert.equal(statSync(join(data, copies[0])).mode & 0o777, 0o600);
  const old = new DatabaseSync(join(data, copies[0]), { readOnly: true });
  assert.equal(Number((old.prepare("select count(*) n from items").get() as any).n), 11, "the copy is the database as it was");
  assert.equal((old.prepare("select kind from items where id = 'df3'").get() as any).kind, "dont-forget");
  old.close();

  // it happens once
  await stop(srv);
  srv = await start(box);
  assert.equal(readdirSync(data).filter((f) => f.startsWith("jot.sqlite.pre-v2-")).length, 1);
  assert.deepEqual((await api.get("/os/api/jot?kind=note")).data.items.map((n: any) => [n.id, n.board.x, n.board.y]), notes.map((n: any) => [n.id, n.board.x, n.board.y]), "spots don't move on a restart");
  // the moved rows work like new ones
  assert.equal((await api.patch("/os/api/jot/df1", { done: true })).data.daily.doneToday, true);
  assert.equal((await api.patch("/os/api/jot/task1", { done: true })).data.doneAt !== null, true);
  assert.deepEqual((await api.patch("/os/api/jot/note1", { x: 500, y: 40 })).data.board.x, 500);
});
