// The shared chat filing (server/chat-filing.ts) on its own: a second server process writing the file between this
// one's reads (a deploy runs two for a moment), several chats changed in one write and heard once, ids that look like
// object keys, and a database restored from a backup starting over. A throwaway data folder; no server is started.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sandbox } from "./helpers.ts";

const dir = (await sandbox()).dir; // config.ts reads the config when it's first imported
process.env.BWOS_DATA = join(dir, "data");
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_HERMES_HOME = join(dir, "hermes");
const filing = await import("../server/chat-filing.ts");
const file = () => filing._paths().file;
const onDisk = () => JSON.parse(readFileSync(file(), "utf8"));

test("a record another process wrote since this one read the file is kept when this one writes", () => {
  filing.update("h:default:a", { pin: true }, "web");
  // the other process (the old server, still up for a moment) files a chat this one never read
  writeFileSync(file(), JSON.stringify({ ...onDisk(), "h:default:b": { settled: true, doneUpTo: 12 }, "~start": { default: 3 } }) + "\n");
  filing.update("h:default:c", { seen: 40 }, "web");
  const kept = onDisk();
  assert.deepEqual(kept["h:default:b"], { settled: true, doneUpTo: 12 }, "the other process's record is still there");
  assert.equal(kept["h:default:a"].pin, true);
  assert.equal(kept["h:default:c"].seen, 40);
  assert.equal(filing.startOf("default"), 3, "and so is where it said the profile started");
  assert.deepEqual(filing.get("h:default:b"), { settled: true, doneUpTo: 12 }, "a read sees it too");
});

test("several chats changed in one write are heard once, as one batch, and each on its own", () => {
  const batches: string[][] = [], each: string[] = [];
  const offB = filing.onBatch((changes) => batches.push(changes.map((c) => c.id)));
  const offE = filing.onChange((id) => each.push(id));
  try {
    const changed = filing.updateMany([["h:default:a", { seen: 50 }], ["h:default:b", { seen: 50 }], ["h:default:c", { seen: 40 }]], "web");
    assert.deepEqual(changed, ["h:default:a", "h:default:b"], "a record that didn't change isn't a change");
    assert.deepEqual(batches, [["h:default:a", "h:default:b"]]);
    assert.deepEqual(each, ["h:default:a", "h:default:b"]);
    assert.deepEqual(filing.updateMany([["h:default:c", { seen: 40 }]], "web"), []);
    assert.equal(batches.length, 1, "nothing changed: nothing heard");
  } finally { offB(); offE(); }
  assert.throws(() => filing.update("~start", { seen: 1 }, "web"), /not a chat/);
});

test("an id shaped like an object's own keys is just a chat's id", () => {
  filing.update("h:default:__proto__", { pin: true }, "web");
  filing.update("__proto__", { seen: 1 }, "web");
  filing.update("constructor", { seen: 2 }, "web");
  assert.equal(({} as any).seen, undefined, "nothing reached every object");
  assert.deepEqual(filing.get("__proto__"), { seen: 1 });
  assert.deepEqual(filing.get("constructor"), { seen: 2 });
  assert.equal(filing.get("toString"), undefined);
  assert.equal(filing.get("h:default:__proto__")?.pin, true);
  filing._reset();
  assert.deepEqual(filing.get("__proto__"), { seen: 1 }, "read back from the file the same");
  assert.equal(filing.get("hasOwnProperty"), undefined);
});

test("a restored database starts over: its starting point and every mark above it come down to its newest id", () => {
  filing.update("h:default:d", { seen: 90, doneUpTo: 90, settled: true, unread: 1, unreadAt: 95 }, "web");
  filing.update("h:other:e", { seen: 90 }, "web");
  const heard: string[][] = [];
  const off = filing.onBatch((c) => heard.push(c.map((x) => x.id)));
  try { filing.rebase("default", 30); } finally { off(); }
  assert.equal(filing.startOf("default"), 30);
  assert.deepEqual(filing.get("h:default:d"), { seen: 30, doneUpTo: 30, settled: true, unread: 1, unreadAt: 30 });
  assert.equal(filing.get("h:default:a")!.seen, 30);
  assert.equal(filing.get("h:other:e")!.seen, 90, "another profile is left alone");
  assert.equal(heard.length, 1, "one write, heard once");
});

test("two processes writing at once: every change of both is kept", async () => {
  const { spawn } = await import("node:child_process");
  const run = (prefix: string) => new Promise<string>((resolve, reject) => {
    const p = spawn(process.execPath, [join(import.meta.dirname, "fixtures", "filing-writer.ts"), prefix, "150"], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d; });
    p.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`writer ${prefix} exited ${code}`))));
  });
  await Promise.all([run("x"), run("y")]);
  const kept = onDisk();
  const missing = ["x", "y"].flatMap((p) => Array.from({ length: 150 }, (_, i) => `h:default:${p}${i}`)).filter((id) => kept[id]?.seen === undefined);
  assert.deepEqual(missing, [], "no write lost to the other process's");
  assert.equal(kept["h:default:a"]?.pin, true, "and what was there before is still there");
});

test("a lock another process holds: the change waits a moment, then fails with try again, and nothing is written", () => {
  const { lock } = filing._paths();
  writeFileSync(lock, "someone-else");
  try {
    const t = Date.now();
    assert.throws(() => filing.update("h:default:locked", { seen: 5 }, "web"), (e: any) => e.code === 503 && e.extra?.retry === true);
    assert.ok(Date.now() - t < 1000, "never a long wait");
    assert.equal(onDisk()["h:default:locked"], undefined);
    assert.equal(readFileSync(lock, "utf8"), "someone-else", "their lock is left alone");
  } finally { rmSync(lock, { force: true }); }
});

test("a lock left by a process that died mid-write is taken over", () => {
  const { lock } = filing._paths();
  writeFileSync(lock, "dead");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  filing.update("h:default:after-crash", { seen: 7 }, "web");
  assert.equal(onDisk()["h:default:after-crash"].seen, 7);
  assert.equal(existsSync(lock), false, "and let go of after");
});
