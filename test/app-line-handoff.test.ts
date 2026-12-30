// The line service can rename and replace anything in the hand-off at any moment. These tests play that line with made-up
// folders: a link at every step, hard links, a FIFO, a device, a file or folder swapped after the OS checked it, a source
// that grows while it's copied, a failed or stopped export, the sockets folder, and a helper process that swaps folders
// for links in a tight loop while the OS files and exports. Nothing the OS reads may come from outside the hand-off, and
// nothing it writes may land outside it (SENTINEL marks the "owner's" files). The hand-off is Linux-only (handoff.ts);
// off Linux the last test shows what the OS does instead.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs, {
  appendFileSync, chmodSync, closeSync, constants, existsSync, linkSync, lstatSync, lutimesSync, mkdirSync, mkdtempSync, openSync,
  readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import fsp, { type FileHandle } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type WebSocket from "ws";
import { copyHandle } from "../server/copy-handle.ts";
import { openFile, openSource, removeExport, sweepExports, writeExport } from "../server/app-line/handoff.ts";
import { connectLocal, listenLocal } from "../server/app-line/local.ts";
import { client, configure, sandbox, start, stop } from "./helpers.ts";

const SENTINEL = "MADE-UP-OWNER-SECRET-7f3a";
const UPLOAD = "made-up phone photo";
const ID = "0123456789abcdef0123456789abcdef";
const LEAF = ["profiles", "sample", "in", ID, "photo.txt"];
const linux = { skip: process.platform !== "linux" && "the hand-off is Linux-only (handoff.ts)" };

/** A hand-off with one received file, and an "owner" folder outside it with the same tree holding SENTINEL. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bwos-handoff-")), spool = join(dir, "spool"), owner = join(dir, "owner");
  for (const root of [spool, owner]) {
    mkdirSync(join(root, ...LEAF.slice(0, -1)), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, ...LEAF), root === spool ? UPLOAD : SENTINEL, { mode: 0o600 });
  }
  return { dir, spool, owner, source: join(spool, ...LEAF), done: () => rmSync(dir, { recursive: true, force: true }) };
}
const read = async (spool: string, source: string) => {
  const { handle } = await openSource(spool, source);
  try { return await handle.readFile("utf8"); } finally { await handle.close(); }
};
/** Every path under a folder, walked by hand without following links. */
function entries(dir: string, prefix = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = prefix + name;
    return lstatSync(join(dir, name)).isDirectory() ? [path, ...entries(join(dir, name), path + "/")] : [path];
  }).sort();
}
const named = (dir: string, name: string) => entries(dir).filter((path) => path.endsWith("/" + name) || path === name);
/** Every byte under a folder (paths and contents), to look for SENTINEL. */
const everything = (dir: string) => entries(dir).map((name) => {
  const path = join(dir, name);
  return path + "\n" + (lstatSync(path).isFile() ? readFileSync(path, "utf8") : "");
}).join("\n");
/** Swap a built-in for a test's own version (named imports follow it), and give back a way to put it back. */
function patch<T extends object, K extends keyof T>(target: T, key: K, make: (original: T[K]) => T[K]) {
  const original = target[key];
  target[key] = make(original);
  syncBuiltinESMExports();
  return () => { target[key] = original; syncBuiltinESMExports(); };
}
const openFds = async () => { await new Promise((resolve) => setTimeout(resolve, 50)); return readdirSync("/proc/self/fd").length; };

test("a link at any folder of the source, or the file itself, is refused", linux, async () => {
  const good = fixture();
  try { assert.equal(await read(good.spool, good.source), UPLOAD); } finally { good.done(); }
  for (let depth = 0; depth <= LEAF.length; depth++) {
    const f = fixture();
    try {
      const at = join(f.spool, ...LEAF.slice(0, depth)), to = join(f.owner, ...LEAF.slice(0, depth));
      renameSync(at, at + ".real");
      symlinkSync(to, at);
      await assert.rejects(read(f.spool, f.source), `a link at depth ${depth}`);
    } finally { f.done(); }
  }
  const f = fixture();
  try {
    symlinkSync(f.dir, join(f.dir, "via"));
    await assert.rejects(read(join(f.dir, "via", "spool"), join(f.dir, "via", "spool", ...LEAF)), "a link above the hand-off");
    await assert.rejects(read(f.spool, f.spool + "/profiles/../../owner/" + LEAF.slice(1).join("/")), "a path that climbs out");
    await assert.rejects(read(f.spool, f.owner + "/" + LEAF.join("/")), "a path outside");
  } finally { f.done(); }
});

test("a hard-linked source, a FIFO and a device are refused, and the FIFO is never opened", linux, async () => {
  const f = fixture();
  try {
    const linked = join(f.spool, ...LEAF.slice(0, -1), "linked.txt");
    linkSync(join(f.owner, ...LEAF), linked);
    await assert.rejects(read(f.spool, linked), "a hard link to an owner file");
    unlinkSync(linked);
    linkSync(f.source, linked);
    await assert.rejects(read(f.spool, f.source), "a received file with a second name");
    unlinkSync(linked);
    assert.equal(await read(f.spool, f.source), UPLOAD);

    const fifo = join(f.spool, ...LEAF.slice(0, -1), "pipe.txt");
    execFileSync("mkfifo", ["-m", "600", fifo]);
    // A writer blocks in open() until something opens the FIFO to read. If the OS opened it, the writer would finish.
    const writer = spawn(process.execPath, ["-e", "require('fs').writeFileSync(process.argv[1], 'x')", fifo], { stdio: "ignore" });
    const exited = new Promise((resolve) => writer.once("exit", resolve));
    await assert.rejects(read(f.spool, fifo), "a FIFO");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(writer.exitCode, null, "the FIFO was never opened, so its writer is still waiting");
    closeSync(openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK));
    writer.kill();
    await exited;

    // The line can't make a device node (no privileges, and none here either), so this drives the file step at /dev itself.
    const dev = openSync("/dev", constants.O_RDONLY | constants.O_DIRECTORY);
    try {
      for (const name of ["null", "zero", "tty"]) await assert.rejects(openFile(dev, name, "/dev"), `/dev/${name}`);
    } finally { closeSync(dev); }
  } finally { f.done(); }
});

test("a source replaced after it was checked is read only from the file that was checked", linux, async () => {
  const f = fixture(), parent = join(f.spool, ...LEAF.slice(0, -1));
  try {
    const { handle } = await openSource(f.spool, f.source);
    renameSync(parent, parent + ".real");
    symlinkSync(join(f.owner, ...LEAF.slice(0, -1)), parent);
    try { assert.equal(await handle.readFile("utf8"), UPLOAD); } finally { await handle.close(); }
    unlinkSync(parent);
    renameSync(parent + ".real", parent);

    // Between naming the file and opening it for reading, the line swaps both the file and its folder.
    let swapped = false;
    const restore = patch(fsp, "open", (original) => (async (path: fs.PathLike, ...rest: [number, number?]) => {
      if (String(path).startsWith("/proc/self/fd/") && !swapped) {
        swapped = true;
        writeFileSync(f.source + ".new", SENTINEL, { mode: 0o600 });
        renameSync(f.source + ".new", f.source);
        renameSync(parent, parent + ".real");
        symlinkSync(join(f.owner, ...LEAF.slice(0, -1)), parent);
      }
      return original(path, ...rest);
    }) as typeof fsp.open);
    try { assert.equal(await read(f.spool, f.source), UPLOAD); } finally { restore(); }
    assert.ok(swapped, "the swap happened inside the open");
  } finally { f.done(); }
});

test("exports land only in the hand-off: links at the root, at exports and at its new folder are refused", linux, async () => {
  const f = fixture(), exports = join(f.spool, "exports");
  const write = (text: string) => writeExport(f.spool, "notes.md", async (file) => { await file.writeFile(text); });
  try {
    const made = await write("made-up notes");
    assert.match(made.path, new RegExp(`^${f.spool}/exports/[a-f0-9]{32}/notes\\.md$`));
    assert.equal(readFileSync(made.path, "utf8"), "made-up notes");
    assert.equal(statSync(made.path).mode & 0o777, 0o600);
    assert.equal(statSync(join(made.path, "..")).mode & 0o777, 0o700);
    removeExport(f.spool, made.path);
    assert.deepEqual(readdirSync(exports), []);

    const before = entries(f.owner);
    renameSync(exports, exports + ".real");
    symlinkSync(f.owner, exports);
    await assert.rejects(write("redirected"), "exports is a link");
    unlinkSync(exports);
    renameSync(exports + ".real", exports);

    // The new export folder is swapped for a link to the owner's folder right after the OS makes it.
    let restore = patch(fs, "mkdirSync", (original) => ((path: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
      const result = original(path, options);
      const token = String(path).match(/\/([a-f0-9]{32})$/)?.[1];
      if (token) { renameSync(join(exports, token), join(f.dir, "moved-" + token)); symlinkSync(f.owner, join(exports, token)); }
      return result;
    }) as typeof fs.mkdirSync);
    try { await assert.rejects(write("redirected"), "the new folder became a link"); } finally { restore(); }
    for (const name of readdirSync(exports)) unlinkSync(join(exports, name));

    // exports itself is swapped for a link (with a same-named folder waiting outside) after the OS opened it.
    let tempted = "";
    restore = patch(fs, "mkdirSync", (original) => ((path: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
      const result = original(path, options);
      const token = String(path).match(/\/([a-f0-9]{32})$/)?.[1];
      if (token && !tempted) {
        tempted = token;
        original(join(f.owner, token), { mode: 0o700 });
        renameSync(exports, exports + ".real");
        symlinkSync(f.owner, exports);
      }
      return result;
    }) as typeof fs.mkdirSync);
    try {
      const staged = await write("made-up export");
      assert.deepEqual(readdirSync(join(f.owner, tempted)), [], "nothing was written in the owner's folder");
      assert.equal(readFileSync(join(exports + ".real", tempted, "notes.md"), "utf8"), "made-up export");
      assert.equal(staged.path, join(exports, tempted, "notes.md"));
      // Clearing it follows the link no more than writing it did: with exports a link, it's refused.
      assert.throws(() => removeExport(f.spool, staged.path));
      assert.ok(existsSync(join(f.owner, tempted)), "the owner's same-named folder stays");
    } finally { restore(); }
    rmSync(join(f.owner, tempted), { recursive: true });
    unlinkSync(exports);
    renameSync(exports + ".real", exports);

    const root = join(f.dir, "root-link");
    symlinkSync(f.spool, root);
    await assert.rejects(writeExport(root, "notes.md", async () => {}), "the hand-off itself is a link");
    assert.deepEqual(entries(f.owner), before, "the owner's folder is as it was");
  } finally { f.done(); }
});

test("a failed or stopped export keeps its handles until it has cleaned up, and never touches another open folder", linux, async () => {
  const f = fixture(), exports = join(f.spool, "exports"), other = join(f.dir, "unrelated");
  mkdirSync(exports, { mode: 0o700 });
  mkdirSync(other, { mode: 0o700 });
  try {
    // While the export is busy the rest of the OS opens folders, and they get the lowest free numbers: if the export had
    // already let its own handles go, its cleanup would act inside one of these instead.
    let token = "";
    const held: number[] = [];
    await assert.rejects(writeExport(f.spool, "notes.md", async (file) => {
      await file.writeFile("half an export");
      token = readdirSync(exports)[0];
      mkdirSync(join(other, token), { mode: 0o700 });
      writeFileSync(join(other, token, "notes.md"), "keep me");
      for (let i = 0; i < 6; i++) held.push(openSync(other, constants.O_RDONLY | constants.O_DIRECTORY));
      throw new Error("made-up failure");
    }), /made-up failure/);
    for (const fd of held) closeSync(fd);
    assert.deepEqual({ leftInExports: readdirSync(exports), unrelatedKept: existsSync(join(other, token, "notes.md")) },
      { leftInExports: [], unrelatedKept: true }, "the failed export was cleared, and only it");

    // Stopped mid-copy: the reason comes back (not a closed-handle error), the export is cleared, the source stays open.
    const big = join(f.dir, "big.bin");
    writeFileSync(big, Buffer.alloc(8 << 20, 1), { mode: 0o600 });
    const source = await fsp.open(big, "r"), stop = new AbortController();
    try {
      await assert.rejects(writeExport(f.spool, "big.bin", async (file) => {
        const copying = copyHandle(source, file, { signal: stop.signal });
        stop.abort();
        await copying;
      }), { name: "AbortError" });
      assert.deepEqual(readdirSync(exports), []);
      assert.equal((await source.stat()).size, 8 << 20, "the source handle is still the caller's");
    } finally { await source.close(); }
  } finally { f.done(); }
});

test("a copy never writes past the size it was given, however the source grows", linux, async () => {
  const f = fixture(), path = join(f.dir, "growing.bin"), out = join(f.dir, "copy.bin");
  try {
    writeFileSync(path, Buffer.alloc(10, 1), { mode: 0o600 });
    const from = await fsp.open(path, "r"), to = await fsp.open(out, "wx");
    try {
      // The line appends to the file it handed over every time the OS writes a piece of it.
      const growing = { write: async (...args: Parameters<FileHandle["write"]>) => {
        appendFileSync(path, Buffer.alloc(1 << 20, 2));
        return to.write(...args);
      } } as unknown as FileHandle;
      await assert.rejects(copyHandle(from, growing, { limit: 10 }), { code: "ECHANGED" });
      assert.equal(statSync(out).size, 10, "only the measured bytes were written");
      await assert.rejects(copyHandle(from, to, { limit: 5 }), { code: "ECHANGED" });
      assert.equal(await copyHandle(from, to), statSync(path).size);
    } finally { await from.close(); await to.close(); }
  } finally { f.done(); }
});

test("cleaning old exports never follows a link and never deletes a folder the line put there", linux, () => {
  const f = fixture(), exports = join(f.spool, "exports"), token = "a".repeat(32), linked = "b".repeat(32);
  try {
    mkdirSync(join(exports, token, "kept by the line"), { recursive: true, mode: 0o700 });
    writeFileSync(join(exports, token, "notes.md"), "old", { mode: 0o600 });
    symlinkSync(join(f.owner, ...LEAF.slice(0, -1)), join(exports, linked));
    const old = new Date(Date.now() - 3 * 86_400_000);
    for (const path of [join(exports, token), join(exports, linked)]) lutimesSync(path, old, old);
    sweepExports(f.spool, Date.now() - 86_400_000);
    assert.equal(readFileSync(join(f.owner, ...LEAF), "utf8"), SENTINEL);
    assert.ok(lstatSync(join(exports, linked)).isSymbolicLink(), "a link is the line's to remove");
    assert.deepEqual(readdirSync(join(exports, token)), ["kept by the line"]);
    removeExport(f.spool, join(exports, linked, "photo.txt"));
    assert.equal(readFileSync(join(f.owner, ...LEAF), "utf8"), SENTINEL);
  } finally { f.done(); }
});

test("the OS's socket: a stale one is probed through its handle, and a failed start leaves no handle and no listener", linux, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "bwos-sock-")), path = join(dir, "sockets", "os.sock"), outside = join(dir, "outside.sock");
  mkdirSync(join(dir, "sockets"), { mode: 0o700 });
  let reached = 0;
  const elsewhere = net.createServer((socket) => { reached++; socket.destroy(); }), busy = net.createServer();
  t.after(() => { elsewhere.close(); busy.close(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise<void>((resolve) => elsewhere.listen(outside, resolve));
  // A stale socket: its listener was killed, so the file stays with nobody behind it.
  try { execFileSync(process.execPath, ["-e", "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))", path], { stdio: "ignore" }); }
  catch { /* killed, as meant */ }
  chmodSync(path, 0o600);
  const before = await openFds();
  // The line swaps the stale socket for a link to a socket outside the folder just as the OS probes it.
  let swapped = false;
  let restore = patch(net, "createConnection", (original) => ((...args: Parameters<typeof net.createConnection>) => {
    if (!swapped) { swapped = true; renameSync(path, path + ".real"); symlinkSync(outside, path); }
    return original(...args);
  }) as typeof net.createConnection);
  let server = httpServer();
  try { await assert.rejects(listenLocal(server, path), /changed/); } finally { restore(); }
  assert.ok(swapped);
  assert.equal(reached, 0, "the probe never reached the socket outside the folder");
  assert.equal(server.listening, false);
  assert.equal(await openFds(), before, "no handle was left open");

  // A socket that's still in use, and a chmod that fails after listening: refused, closed, nothing left behind.
  unlinkSync(path);
  await new Promise<void>((resolve) => busy.listen(path, resolve));
  chmodSync(path, 0o600);
  await assert.rejects(listenLocal(server = httpServer(), path), /in use/);
  assert.equal(server.listening, false);
  await new Promise((resolve) => busy.close(resolve)); // (it held the probe's connection: count once that's gone)
  assert.equal(await openFds(), before);
  restore = patch(fs, "chmodSync", () => (() => { throw Object.assign(new Error("made-up chmod failure"), { code: "EPERM" }); }) as typeof fs.chmodSync);
  try { await assert.rejects(listenLocal(server = httpServer(), path), /made-up chmod failure/); } finally { restore(); }
  assert.equal(server.listening, false, "never left half-started");
  assert.equal(existsSync(path), false, "its socket went with it");
  assert.equal(await openFds(), before);

  await listenLocal(server = httpServer(), path);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(await openFds(), before, "closing the server lets the folder's handle go");
});

// The line's side of the race. Each folder is exchanged, in one atomic step (Linux renameat2 RENAME_EXCHANGE), with a link
// to the owner's folder beside it, so it is always there, a folder or a link, and nothing the OS does can stop the
// swapping. A pair can hold each state for a random time up to its limit (ns), so a check and the use after it differ.
const SWAPPER = String.raw`
import ctypes, json, os, random, sys, time
libc = ctypes.CDLL(None, use_errno=True)
pairs, end = json.loads(sys.argv[1]), time.monotonic() + float(sys.argv[2]) / 1000
def exchange(path):
    if libc.renameat2(-100, path.encode(), -100, (path + ".l").encode(), 2):
        raise OSError(ctypes.get_errno(), "renameat2 " + path)
def hold(ns):
    until = time.perf_counter_ns() + random.randrange(ns) if ns else 0
    while time.perf_counter_ns() < until: pass
for path, target, ns in pairs: os.symlink(target, path + ".l")
swaps = [0] * len(pairs)
while time.monotonic() < end:
    for i, (path, target, ns) in enumerate(pairs):
        exchange(path); hold(ns); exchange(path); hold(ns); swaps[i] += 2
for path, target, ns in pairs: os.unlink(path + ".l")
print(json.dumps(swaps))`;
/** Swap each [folder, link target, hold ns] for `ms`; resolves with each folder's number of swaps. */
function swapper(pairs: [string, string, number][], ms: number) {
  const child = spawn("python3", ["-I", "-c", SWAPPER, JSON.stringify(pairs), String(ms)], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  return new Promise<number[]>((resolve, reject) => child.once("exit", (code) => code === 0 ? resolve(JSON.parse(out)) : reject(new Error("swapper failed"))));
}
const SWAPS = 1000; // each folder must really have flipped at least this often for a run to count

test("a folder swapped for a link in a tight loop never redirects a read or a write (direct)", { ...linux, timeout: 60_000 }, async (t) => {
  const f = fixture(), exports = join(f.spool, "exports"), target = join(f.owner, "exports-target");
  mkdirSync(exports, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  const owner = entries(f.owner);
  try {
    const ms = 5000, racing = swapper([[join(f.spool, ...LEAF.slice(0, -1)), join(f.owner, ...LEAF.slice(0, -1)), 0], [exports, target, 200_000]], ms);
    const counts = { reads: 0, readsRefused: 0, writes: 0, writesRefused: 0 }, end = Date.now() + ms - 200, leaks: string[] = [];
    await Promise.all([
      (async () => {
        while (Date.now() < end) {
          try { const text = await read(f.spool, f.source); counts.reads++; if (text !== UPLOAD) leaks.push(text); }
          catch { counts.readsRefused++; }
        }
      })(),
      (async () => {
        while (Date.now() < end) {
          try { await writeExport(f.spool, "notes.md", async (file) => { await file.writeFile("made-up export"); }); counts.writes++; }
          catch { counts.writesRefused++; }
        }
      })(),
    ]);
    const swaps = await racing, escapes = { reads: leaks.length, writes: entries(f.owner).filter((path) => !owner.includes(path)).length };
    t.diagnostic(`direct race: ${ms} ms, swaps ${JSON.stringify(swaps)} (source folder, exports), ${JSON.stringify(counts)}, escapes ${JSON.stringify(escapes)}`);
    assert.deepEqual(escapes, { reads: 0, writes: 0 }, "nothing came from or went outside the hand-off");
    assert.ok(swaps.every((n) => n >= SWAPS), "both folders really flipped");
    assert.ok(counts.reads > 0 && counts.readsRefused > 0 && counts.writes > 0 && counts.writesRefused > 0, "both paths ran and both met a swap");
    assert.equal(readFileSync(join(f.owner, ...LEAF), "utf8"), SENTINEL);
    assert.equal(named(f.spool, "notes.md").length, counts.writes, "every export the OS wrote is in the hand-off");
    assert.doesNotMatch(everything(f.spool), new RegExp(SENTINEL));
  } finally { f.done(); }
});

const localKey = "47".repeat(32);
/** An OS whose phone line is this test: its socket, a booted phone, and replies matched to what was sent. */
async function lineServer(t: { after: (fn: () => Promise<void>) => void }, f: ReturnType<typeof fixture>, setup: (box: Awaited<ReturnType<typeof sandbox>>, c: any) => void = () => {}, env: NodeJS.ProcessEnv = {}) {
  const box = await sandbox(), osSocket = join(box.dir, "sock", "os.sock");
  writeFileSync(join(box.library, "Sample manual.txt"), "made-up manual");
  configure(box, (c) => {
    c.features = { appLine: true };
    c.appLine = { osSocket, uploadSpool: f.spool };
    c.hermes = { profiles: [{ id: "default", name: "Sample agent" }, { id: "second", name: "Second agent" }] };
    setup(box, c);
  });
  const server = await start(box, { BWOS_APP_LINE_LOCAL_KEY: localKey, ...env });
  const ws: WebSocket = await connectLocal(osSocket, "/os/api/app-line/local", "os", localKey);
  t.after(async () => { ws.terminate(); await stop(server); rmSync(box.dir, { recursive: true, force: true }); f.done(); });
  const waiting = new Map<string, (frame: any) => void>(), frames: string[] = [];
  const line = { box, ws, frames, say: undefined as any, owner: client(box) };
  let n = 0;
  ws.on("message", (raw) => {
    const text = raw.toString(), frame = JSON.parse(text);
    frames.push(text);
    if (frame.t === "agent.say") line.say = frame;
    const key = frame.res?.id ?? frame.id;
    waiting.get(key)?.(frame);
    waiting.delete(key);
  });
  const send = (payload: object, key = String(++n)) => new Promise<any>((resolve) => {
    waiting.set(key, resolve);
    ws.send(JSON.stringify("req" in payload ? payload : { id: key, ...payload }));
  });
  const device = "race-phone", call = (m: string, p: object) => { const id = String(++n); return send({ device, req: { t: "req", id, m, p } }, id); };
  assert.equal((await call("boot", { app: "Fixture", protocol: 0, platform: "ios" })).res.ok, true);
  const upload = (name: string) => send({ device, fileUpload: { source: f.source, name, agent: "default" } });
  /** The owner sends the Library's sample manual to an agent; the line gets the message and the file's ref. */
  async function ownerSends() {
    const ref = (await call("search", { q: "Sample manual", in: ["file"] })).res.r.hits[0].file.ref;
    const receipt = line.owner.post("/os/api/app-line/agent/say", { agent: "default", key: "handoff-race", text: "See the manual.", files: [ref] });
    for (let i = 0; !line.say && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(line.say, "the OS asked the line to deliver the owner's message");
    const finish = async () => {
      ws.send(JSON.stringify({ t: "agent.say.result", id: line.say.id, ok: true, talk: "os-talk:default:sample", message: "sample-message" }));
      return receipt;
    };
    return { ref, finish };
  }
  return { ...line, send, call, upload, ownerSends };
}

test("filing replies distinguish final refusals from failures that can be retried", { ...linux, timeout: 30_000 }, async (t) => {
  const f = fixture(), preload = join(f.dir, "filing-errors.mjs");
  const unreadable = join(f.dir, "unreadable"), diskFull = join(f.dir, "disk-full");
  writeFileSync(preload, `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const stat = fs.fstatSync, space = fs.statfsSync;
    fs.fstatSync = (fd, ...args) => {
      if (fs.existsSync(${JSON.stringify(unreadable)}) && fs.readlinkSync("/proc/self/fd/" + fd) === ${JSON.stringify(f.source)})
        throw Object.assign(new Error("Temporary fixture read error"), { code: "EIO" });
      return stat(fd, ...args);
    };
    fs.statfsSync = (path, ...args) => fs.existsSync(${JSON.stringify(diskFull)}) ? { bavail: 0n, bsize: 4096n } : space(path, ...args);
    syncBuiltinESMExports();`);
  const projectRoot = join(f.dir, "sample-projects"), project = join(projectRoot, "Sample Shed");
  mkdirSync(project, { recursive: true });
  const line = await lineServer(t, f, (_, c) => {
    c.instance = { product: "Sample OS", owner: "Rowan" };
    c.projects = { roots: [{ path: projectRoot, kind: "mine" }] };
  }, { NODE_OPTIONS: "--import=" + preload });
  const device = "race-phone", other = "other-phone";
  const upload = { source: f.source, name: "Sample note.txt", agent: "default" };
  const send = (input = {}, owner = device) => line.send({ device: owner, fileUpload: { ...upload, ...input } });
  const error = async (input: object, kind: string, permanent: boolean, owner = device) => {
    const reply = await send(input, owner);
    assert.deepEqual([reply.error?.kind, reply.error?.permanent], [kind, permanent], JSON.stringify(reply));
  };
  await error({ source: f.source + ".missing" }, "not-found", true);
  const link = f.source + ".link";
  symlinkSync(f.source, link);
  await error({ source: link }, "not-found", true);
  await error({ name: "../wrong.txt" }, "failed", true);
  await error({ project: "missing-shed" }, "not-found", true);
  await error({ key: "" }, "failed", true);

  writeFileSync(unreadable, "");
  const key = "sample-save";
  await error({ key }, "busy", false);
  unlinkSync(unreadable);

  renameSync(line.box.library, line.box.library + ".offline");
  await error({ key }, "busy", false);
  renameSync(line.box.library + ".offline", line.box.library);
  renameSync(projectRoot, projectRoot + ".offline");
  await error({ project: "sample-shed" }, "busy", false);
  renameSync(projectRoot + ".offline", projectRoot);
  symlinkSync(f.owner, join(project, "Assets"));
  await error({ project: "sample-shed" }, "failed", true);
  unlinkSync(join(project, "Assets"));

  writeFileSync(diskFull, "");
  await error({ key }, "too-big", false);
  unlinkSync(diskFull);
  const saved = await send({ key });
  assert.equal(readFileSync(saved.path, "utf8"), UPLOAD);
  assert.equal((await send({ key })).path, saved.path);
  await line.send({ device: other, req: { t: "req", id: "boot-other", m: "boot", p: { app: "Fixture", protocol: 0, platform: "ios" } } }, "boot-other");
  await error({ key }, "not-found", true, other);
  await error({}, "not-found", true, other);

  for (let i = 1; i < 128; i++) writeFileSync(join(saved.path, "..", `Sample note-${i}.txt`), "A made-up note.");
  await error({}, "failed", true);
});

test("the OS files and exports while the line swaps folders for links, and nothing leaves the hand-off", { ...linux, timeout: 120_000 }, async (t) => {
  const f = fixture(), exports = join(f.spool, "exports"), target = join(f.owner, "exports-target"), parent = join(f.spool, ...LEAF.slice(0, -1));
  mkdirSync(exports, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  // A workspace holding both the hand-off and an ordinary folder, and an archived room linking a file in each.
  const handoffNote = join(f.spool, "Handoff note.txt"), workspaceNote = join(f.dir, "Notes", "Workspace note.txt");
  writeFileSync(handoffNote, "made-up hand-off note", { mode: 0o600 });
  mkdirSync(join(f.dir, "Notes"));
  writeFileSync(workspaceNote, "made-up workspace note");
  const line = await lineServer(t, f, (box, c) => {
    c.workspaces = [{ name: "Sample files", path: f.dir }];
    const archive = join(box.dir, "data", "rooms", ".archive"), now = new Date().toISOString();
    mkdirSync(archive, { recursive: true });
    writeFileSync(join(archive, "sample-room.json"), JSON.stringify({ id: "sample-room", name: "Sample room", lead: "default", members: ["default", "second"],
      createdAt: now, updatedAt: now, messages: [{ id: "sample-message", from: "default", kind: "message", at: now, text: `Two notes.\nMEDIA:${handoffNote}\nMEDIA:${workspaceNote}` }] }));
  });
  const { send, call, upload } = line;

  // The phone and the browser never open a hand-off file by its path: not from a workspace, not from a chat link.
  const found = (await call("search", { q: "note", in: ["file"] })).res.r.hits.map((hit: any) => hit.file.name);
  assert.ok(found.includes("Workspace note") && !found.includes("Handoff note"), JSON.stringify(found));
  const room = (await call("talks.open", { talk: "room:sample-room" })).res.r;
  assert.deepEqual(room.messages.flatMap((m: any) => m.files.map((file: any) => file.name)), ["Workspace note.txt"]);
  const preview = (path: string) => line.owner.get(`/os/api/preview/info?doc=${encodeURIComponent(path)}&from=room:sample-room`);
  assert.equal((await preview(workspaceNote)).status, 200);
  assert.equal((await preview(handoffNote)).status, 403);

  // Fixed links first: the OS says the upload isn't available, and files nothing.
  renameSync(parent, parent + ".real");
  symlinkSync(join(f.owner, ...LEAF.slice(0, -1)), parent);
  assert.match((await upload("linked.txt")).error.say, /isn't available to save/);
  unlinkSync(parent);
  renameSync(parent + ".real", parent);
  linkSync(f.source, f.source + ".second");
  assert.match((await upload("hard-linked.txt")).error.say, /isn't available to save/);
  unlinkSync(f.source + ".second");
  assert.equal(readFileSync((await upload("calm.txt")).path, "utf8"), UPLOAD);

  const { ref, finish } = await line.ownerSends(), before = entries(f.owner);
  const ms = 6000, racing = swapper([[parent, join(f.owner, ...LEAF.slice(0, -1)), 0], [exports, target, 200_000]], ms);
  const counts = { filed: 0, filingRefused: 0, exported: 0, exportRefused: 0 }, end = Date.now() + ms - 300, paths: string[] = [];
  await Promise.all([
    (async () => {
      for (let i = 0; Date.now() < end; i++) {
        const result = await upload(`race-${i}.txt`);
        if (result.path) { counts.filed++; paths.push(result.path); } else counts.filingRefused++;
      }
    })(),
    (async () => {
      while (Date.now() < end) {
        const result = await send({ fileExport: { ref, agent: "default" } });
        if (result.path) counts.exported++; else counts.exportRefused++;
      }
    })(),
  ]);
  const swaps = await racing;
  const escapes = { filing: paths.filter((path) => readFileSync(path, "utf8") !== UPLOAD).length,
    exports: entries(f.owner).filter((path) => !before.includes(path)).length };
  t.diagnostic(`OS race: ${ms} ms, swaps ${JSON.stringify(swaps)} (source folder, exports), ${JSON.stringify(counts)}, escapes ${JSON.stringify(escapes)}`);
  assert.deepEqual(escapes, { filing: 0, exports: 0 }, "nothing came from or went outside the hand-off");
  assert.ok(swaps.every((n) => n >= SWAPS), "both folders really flipped");
  assert.ok(counts.filed > 0 && counts.filingRefused > 0 && counts.exported > 0 && counts.exportRefused > 0, "both paths ran and both met a swap");
  assert.equal(readFileSync(join(f.owner, ...LEAF), "utf8"), SENTINEL);
  assert.equal(named(f.spool, "Sample manual.txt").length, counts.exported, "every export the OS wrote is in the hand-off");
  for (const token of readdirSync(exports)) assert.equal(readFileSync(join(exports, token, "Sample manual.txt"), "utf8"), "made-up manual");
  assert.doesNotMatch(everything(line.box.library), new RegExp(SENTINEL), "the owner's file never reached the Library");
  assert.doesNotMatch(line.frames.join("\n"), new RegExp(SENTINEL), "nor anything the OS sent the line");

  // The receipt clears every export the OS made, through its own handles.
  assert.equal((await finish()).status, 200);
  assert.deepEqual(readdirSync(exports), []);
});

test("a source that grows while the OS files it is refused, and nothing past its size reaches the Library", { ...linux, timeout: 60_000 }, async (t) => {
  const f = fixture(), preload = join(f.dir, "grow.mjs"), written = join(f.dir, "written");
  // Inside the OS: right after the OS measures the file it opened, the line appends 4 MB to it. Every byte the OS writes
  // into its Library staging copy is counted, however it writes it (a handle or a stream), even if the copy is removed.
  writeFileSync(preload, `import fs, { appendFileSync, writeFileSync } from "node:fs"; import fsp from "node:fs/promises"; import { syncBuiltinESMExports } from "node:module";
    let total = 0;
    const count = (n) => { total += n; writeFileSync(process.env.BWOS_TEST_WRITTEN, String(total)); };
    const open = fsp.open, stream = fs.createWriteStream;
    fsp.open = async (path, ...rest) => {
      const handle = await open(path, ...rest);
      if (String(path).startsWith("/proc/self/fd/") && typeof rest[0] === "number" && !(rest[0] & 3)) {
        const stat = handle.stat.bind(handle);
        handle.stat = async (...a) => { const info = await stat(...a); appendFileSync(process.env.BWOS_TEST_GROW, Buffer.alloc(4 << 20, 7)); return info; };
      }
      if (String(path).includes(".phone-upload-")) {
        const write = handle.write.bind(handle);
        handle.write = async (...a) => { const result = await write(...a); count(result.bytesWritten); return result; };
      }
      return handle;
    };
    fs.createWriteStream = (path, ...rest) => {
      const out = stream(path, ...rest);
      if (String(path).includes(".phone-upload-")) out.once("close", () => count(out.bytesWritten));
      return out;
    };
    syncBuiltinESMExports();`);
  writeFileSync(written, "0");
  const line = await lineServer(t, f, () => {}, { NODE_OPTIONS: "--import=" + preload, BWOS_TEST_GROW: f.source, BWOS_TEST_WRITTEN: written });
  const result = await line.upload("grown.txt");
  assert.ok(result.error && !result.path, JSON.stringify(result));
  assert.ok(statSync(f.source).size > UPLOAD.length, "the source did grow");
  const bytes = Number(readFileSync(written, "utf8"));
  t.diagnostic(`declared ${UPLOAD.length} bytes, the OS wrote ${bytes} into the Library`);
  assert.ok(bytes <= UPLOAD.length, `the OS wrote ${bytes} bytes for a ${UPLOAD.length}-byte file`);
  const filed = entries(line.box.library).filter((path) => lstatSync(join(line.box.library, path)).isFile());
  assert.deepEqual(filed, ["Sample manual.txt"], "no copy, whole or partial, was left in the Library");
});

test("off Linux the OS starts and its phone socket works, and filing and exports say they aren't set up", { timeout: 60_000 }, async (t) => {
  const f = fixture(), preload = join(f.dir, "darwin.mjs");
  // On Linux, only handoff.ts is told it's on a Mac (native modules elsewhere load by the real platform).
  writeFileSync(preload, `const real = process.platform;
    Object.defineProperty(process, "platform", { get: () => /\\/server\\/app-line\\/handoff\\.ts:/.test(new Error().stack) ? "darwin" : real });`);
  const line = await lineServer(t, f, () => {}, process.platform === "linux" ? { NODE_OPTIONS: "--import=" + preload } : {});
  assert.equal((await line.upload("anything.txt")).error.say, "Saving phone files to the Library isn't set up.");
  const { ref, finish } = await line.ownerSends();
  assert.equal((await line.send({ fileExport: { ref, agent: "default" } })).error.say, "Sending OS files through the phone line isn't set up.");
  assert.equal((await finish()).status, 200);
  assert.equal(existsSync(join(f.spool, "exports")), false, "nothing was made in the hand-off");
});
