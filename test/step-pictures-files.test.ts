// A Crew step's picture, as server/step-pictures.ts opens it, in this process (so the file calls it makes can be watched):
// a file with a second name is refused before anything walks the registered private folders; the Library copy's sidecar
// is opened once, with no link followed and without waiting on a pipe; a read that fails while the copy is checked
// closes what it opened and says "gone"; and what's kept of each chat between asks has a byte cap. Made-up files only.
import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs, { linkSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { homes, sandbox, useSandbox, type Box } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAAJJRU5ErkJggg==", "base64");
const CHAT = "20261209_120000_aaaa1111";
const NOW = () => Date.now() / 1000;
let box: Box, db: DatabaseSync, work: string, cache: string, guarded: string, writer: ChildProcess | null = null;
let sp: typeof import("../server/step-pictures.ts"), library: typeof import("../server/library.ts");
let n = 0;
const look = (sid: string, args: unknown, name = "vision_analyze") => {
  const id = `call_${++n}`;
  db.prepare("insert into messages (session_id, role, content, tool_calls, timestamp) values (?, 'assistant', '', ?, ?)")
    .run(sid, JSON.stringify([{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }]), NOW());
  db.prepare("insert into messages (session_id, role, content, tool_call_id, tool_name, timestamp) values (?, 'tool', ?, ?, ?, ?)").run(sid, JSON.stringify({ success: true, analysis: "ok" }), id, name, NOW() + 0.5);
};
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const prov = (name: string, bytes: Buffer) => `source: agent:mira\ntool: hermes image_gen\ncreated: 2026-12-09T00:00:00.000Z\norigin_ref: hermes-cache:mira-images/${name}\nsha256: ${sha(bytes)}\nclass: internal\n`;
const openFds = () => readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;

before(async () => {
  box = await sandbox();
  useSandbox(box);
  work = join(box.dir, "work");
  cache = join(box.dir, "hermes-cache");
  guarded = join(box.dir, "guarded");
  mkdirSync(work, { recursive: true });
  mkdirSync(guarded, { recursive: true });
  for (let i = 0; i < 5; i++) writeFileSync(join(guarded, `k${i}`), "a private file");
  writeFileSync(join(work, "one.png"), PNG);
  linkSync(join(work, "one.png"), join(work, "two-names.png"));
  // the Library's copies of pictures Hermes has cleared, each with its sidecar
  const inbox = join(box.library, "Inbox", "Mira");
  mkdirSync(inbox, { recursive: true });
  const ledger: Record<string, string> = {};
  const copy = (name: string, bytes: Buffer) => { writeFileSync(join(inbox, name), bytes); ledger[`mira-images/${name}`] = `Inbox/Mira/${name}`; return join(inbox, name); };
  // a sidecar that's a pipe, one that's a link to a good sidecar elsewhere, and a copy big enough to be read in parts
  const fifo = copy("img_fifo.png", PNG);
  execFileSync("mkfifo", [`${fifo}.prov.yml`]);
  const linked = copy("img_linked.png", PNG);
  mkdirSync(join(box.dir, "elsewhere"), { recursive: true });
  writeFileSync(join(box.dir, "elsewhere", "good.prov.yml"), prov("img_linked.png", PNG));
  symlinkSync(join(box.dir, "elsewhere", "good.prov.yml"), `${linked}.prov.yml`);
  const large = Buffer.concat([PNG, Buffer.alloc(200 * 1024)]);
  writeFileSync(`${copy("img_large.png", large)}.prov.yml`, prov("img_large.png", large));
  writeFileSync(join(box.dir, "data", "library-captured.json"), JSON.stringify(ledger));
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
  cfg.library.sources = [{ id: "mira-images", agent: "mira", capture: true, path: cache }];
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  db = new DatabaseSync(join(homes(box).BWOS_HERMES_HOME, "state.db"));
  db.exec(`pragma journal_mode = wal;
    create table sessions (id text primary key, source text not null, title text, started_at real not null, parent_session_id text, end_reason text);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text);`);
  db.prepare("insert into sessions (id, source, started_at) values (?, 'api_server', 1)").run(CHAT);
  look(CHAT, { image_url: join(work, "two-names.png") });
  look(CHAT, { image_url: join(cache, "img_large.png") });
  sp = await import("../server/step-pictures.ts");
  library = await import("../server/library.ts");
  (await import("../server/blocked.ts")).registerBlockedPaths([guarded]);
});
after(() => { mock.restoreAll(); syncBuiltinESMExports(); writer?.kill("SIGKILL"); db?.close(); });

test("a file with a second name is refused before anything walks the registered private folders", () => {
  const walked: string[] = [];
  const real = fs.readdirSync;
  mock.method(fs, "readdirSync", function (this: unknown, p: fs.PathLike, ...rest: any[]) { walked.push(String(p)); return (real as any).call(fs, p, ...rest); });
  syncBuiltinESMExports();
  try {
    const found = sp.find("default", CHAT, join(work, "two-names.png"));
    found.file?.close();
    assert.equal(found.state, "hidden");
    assert.deepEqual(walked.filter((p) => p.startsWith(guarded)), [], "the private folders weren't walked for it");
  } finally { mock.restoreAll(); syncBuiltinESMExports(); }
});

test("the copy's sidecar is opened once, following no link and never waiting on a pipe, though it looked like a plain file a moment before", () => {
  // what a check-then-open sees when the sidecar is swapped between the two: the path's own look says a small plain file
  const plain = statSync(join(box.dir, "elsewhere", "good.prov.yml"));
  const realLstat = fs.lstatSync;
  mock.method(fs, "lstatSync", function (this: unknown, p: fs.PathLike, ...rest: any[]) { return String(p).endsWith(".prov.yml") ? plain : (realLstat as any).call(fs, p, ...rest); });
  syncBuiltinESMExports();
  try {
    // a pipe: something writes to it two seconds from now; nothing may wait for that
    const fifo = join(box.library, "Inbox", "Mira", "img_fifo.png.prov.yml");
    writer = spawn("sh", ["-c", `sleep 2; printf 'x' > "${fifo}"`], { stdio: "ignore" });
    const t = Date.now();
    assert.equal(library.capturedCopy(join(cache, "img_fifo.png")), null);
    assert.ok(Date.now() - t < 1000, `answered at once: ${Date.now() - t} ms`);
    // a link to a sidecar that would pass: not followed
    assert.equal(library.capturedCopy(join(cache, "img_linked.png")), null);
  } finally { mock.restoreAll(); syncBuiltinESMExports(); writer?.kill("SIGKILL"); writer = null; }
});

test("a read that fails while the Library's copy is checked closes what it opened and says the picture is gone", () => {
  const realRead = fs.readSync;
  mock.method(fs, "readSync", function (this: unknown, fd: number, buf: any, off: any, len: any, pos: any) {
    if (typeof len === "number" && len > 1024) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
    return (realRead as any).call(fs, fd, buf, off, len, pos);
  });
  syncBuiltinESMExports();
  try {
    const before = openFds();
    let found: ReturnType<typeof sp.find> | undefined;
    assert.doesNotThrow(() => { found = sp.find("default", CHAT, join(cache, "img_large.png")); });
    found?.file?.close();
    assert.equal(found?.state, "gone");
    assert.equal(openFds(), before, "nothing left open");
  } finally { mock.restoreAll(); syncBuiltinESMExports(); }
});

test("what's kept of each chat between asks has a byte cap, not only a count of chats", () => {
  // (long by its folders: each name in a path stays under the system's own limit)
  const long = (k: number, i: number, j: number) => join(work, ..."abcd".split("").map((c) => c.repeat(220)), `${k}-${i}-${j}.png`);
  for (let k = 0; k < 3; k++) {
    const sid = `20261209_190000_cap${k}`;
    db.exec("begin");
    for (let i = 0; i < 200; i++) look(sid, { prompt: "x", reference_image_urls: Array.from({ length: 12 }, (_, j) => long(k, i, j)) }, "image_generate");
    db.exec("commit");
    sp.find("default", sid, long(k, 0, 0)).file?.close();
  }
  assert.equal(typeof sp.cacheBytes, "function");
  assert.ok(sp.cacheBytes() <= sp.CACHE_BYTES, `${sp.cacheBytes()} kept, at most ${sp.CACHE_BYTES}`);
  // a chat let go is read again when asked
  assert.equal(sp.find("default", "20261209_190000_cap0", long(0, 5, 3)).state, "gone");
});
