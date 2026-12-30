// What's asked for ahead of a press writes nothing (src/lib/answers.ts ahead, header x-bwos-ahead): after a restart in the
// middle of a room's round or a channel's reply, the first plain read saves that it was cut off; a read on a guess shows
// the same, leaves the files as they are and says the open has to ask for itself.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const AT = "2026-10-01T10:00:00.000Z", CH = "ch-00000001", ROOM = "room-1234";
let box: Box, srv: ChildProcess;
const room = () => join(box.dir, "data", "rooms", `${ROOM}.json`), posts = () => join(box.dir, "data", "channels", `${CH}.json`);
before(async () => {
  box = await sandbox();
  mkdirSync(join(box.dir, "data", "rooms"), { recursive: true });
  mkdirSync(join(box.dir, "data", "channels"), { recursive: true, mode: 0o700 });
  writeFileSync(room(), JSON.stringify({ id: ROOM, name: "Plan", members: ["default"], lead: null, createdAt: AT, updatedAt: AT, running: true, speaking: "default", speakingSince: AT, queue: ["default"], sessions: {}, seen: {}, messages: [{ id: "m1", at: AT, from: "bruce", text: "Go", kind: "message" }] }));
  writeFileSync(join(box.dir, "data", "channels", "channels.json"), JSON.stringify({ v: 2, sections: [{ id: "sec-00000001", name: "Work", order: 0 }], channels: [{ id: CH, slug: "general", name: "general", description: "", sectionId: "sec-00000001", order: 0, defaultAgent: null, autoReply: false, createdAt: AT, archived: false }] }));
  writeFileSync(posts(), JSON.stringify({ v: 2, next: 2, read: 0, readAt: null, activity: AT, archives: [], links: [], posts: [{ id: "p000000000001", at: AT, kind: "post", seq: 1, by: "owner", byName: "Owner", body: "Still there?", threadRef: { profile: "default", session: "s1" }, answer: { state: "working", text: "", at: AT } }] }));
  srv = await start(box);
});
after(async () => { if (srv) await stop(srv); });
const get = async (path: string, ahead: boolean) => {
  const r = await fetch(box.base + path, { headers: { cookie: `bwos=${TOKEN}`, ...(ahead ? { "x-bwos-ahead": "1" } : {}) } });
  return { status: r.status, again: r.headers.get("x-bwos-ahead"), body: await r.json() as any };
};

for (const [what, path, file, cutOff] of [
  ["a room", `/os/api/rooms/${ROOM}`, room, (b: any) => b.running === false && /restarted/.test(b.messages.at(-1).text)],
  ["a channel", `/os/api/channels/${CH}`, posts, (b: any) => b.posts[0].answer.state === "failed"],
] as const) test(`${what} asked for ahead shows as cut off and saves nothing; the real open saves it`, async () => {
  const was = readFileSync(file(), "utf8");
  for (let i = 0; i < 2; i++) {
    const guess = await get(path, true);
    assert.equal(guess.status, 200, JSON.stringify(guess.body));
    assert.ok(cutOff(guess.body));
    assert.equal(guess.again, "again", "the open can't stand on this one");
    assert.equal(readFileSync(file(), "utf8"), was);
  }
  const real = await get(path, false);
  assert.ok(cutOff(real.body));
  assert.notEqual(readFileSync(file(), "utf8"), was, "saved as cut off");
  const next = await get(path, true);
  assert.equal(next.again, null, "nothing left to save: this one will do for the open");
  assert.deepEqual(next.body, (await get(path, false)).body, "and it's the very same answer");
});
