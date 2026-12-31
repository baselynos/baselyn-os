// The standard how-to videos (server/help-pack.ts): who gets them, what's fetched and when, and that nothing wrong is ever
// kept or shown. A made-up website on this machine stands in for baselynos.app.
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "bwos-help-pack-")), lib = join(tmp, "library"), base = join(lib, "How-to videos");
mkdirSync(lib, { recursive: true });

const site = new Map<string, Buffer | "cut" | "away">();
let hits: string[] = [], slow = 0;
const web = createServer(async (q, res) => {
  hits.push(q.url!);
  const b = site.get(q.url!);
  if (slow) await new Promise((r) => setTimeout(r, slow));
  if (b === "away") { res.writeHead(302, { location: "/other" }); return res.end(); }
  if (b === "cut") { res.writeHead(200, { "content-length": 13 }); res.write(Buffer.from("my-fi")); return setTimeout(() => res.destroy(), 20); }
  if (!b) { res.writeHead(404); return res.end("no"); }
  res.writeHead(200, { "content-length": b.length }); res.end(b);
});
await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}/v/`;
after(() => { web.close(); rmSync(tmp, { recursive: true, force: true }); });

process.env.BWOS_CONFIG = join(tmp, "config.json");
process.env.BWOS_DATA = join(tmp, "data");
process.env.NODE_ENV = "test";
writeFileSync(process.env.BWOS_CONFIG, JSON.stringify({ host: "127.0.0.1", port: 1, library: { root: lib }, help: { standardUrl: url } }));
const { config } = await import("../server/config.ts");
const help = await import("../server/help.ts"), pack = await import("../server/help-pack.ts");

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** Put a file up the way tutorials/pack.ts does, named by what's in it. */
const up = (words: string, ext: string) => {
  const b = Buffer.from(words), s = sha(b), name = `${s.slice(0, 32)}.${ext}`;
  site.set(`/v/files/${name}`, b);
  return { name, size: b.length, sha256: s };
};
const lesson = (id: string, number: number, more: object = {}) => ({
  id, number, question: `How do I ${id}?`, series: "Standard", area: "Files and documents", help: [id], link: "/?view=library", seconds: { wide: 20, phone: 19 },
  files: { "wide.mp4": up(`${id} wide`, "mp4"), "wide.jpg": up(`${id} picture`, "jpg"), "phone.mp4": up(`${id} phone`, "mp4") }, ...more,
});
const list = (...lessons: object[]) => site.set("/v/index.json", Buffer.from(JSON.stringify({ format: 1, lessons })));
const own = (id: string, topic: string) => {
  const d = join(base, id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "a.mp4"), "mine");
  writeFileSync(join(d, "lesson.json"), JSON.stringify({ id, number: 1, question: `Mine: ${topic}?`, series: "Ours", help: [topic], files: { "wide.mp4": { name: "a.mp4" } } }));
};
const ids = async () => (await help.shown()).lessons.map((l) => l.id);
const wide = async (id: string) => (await help.shown()).lessons.find((l) => l.id === id)!.video.wide!.mp4;
const bad = (e: any) => e.code === 502 && /couldn't be fetched/.test(e.message);

beforeEach(() => {
  site.clear(); slow = 0;
  rmSync(base, { recursive: true, force: true }); rmSync(join(tmp, "data"), { recursive: true, force: true });
  config.help = { standardUrl: url };
  help.forget(); pack.restart(); hits = [];
});

test("an OS with no videos of its own gets the standard ones, and a video comes only when it's played", async () => {
  list(lesson("add-a-file", 2), lesson("my-files", 1));
  const got = await help.shown();
  assert.deepEqual(got.lessons.map((l) => l.id), ["my-files", "add-a-file"], "in order");
  assert.equal(got.note, null);
  assert.equal(got.standard, true);
  assert.equal(got.lessons[0].link, "/?view=library");
  assert.deepEqual(hits, ["/v/index.json"], "the list, and no video yet");
  const path = got.lessons[0].video.wide!.mp4;
  assert.ok(path.startsWith("~standard/"));
  assert.equal(readFileSync(await help.videoFile(path), "utf8"), "my-files wide");
  assert.equal(hits.length, 2);
  await help.videoFile(path);
  assert.equal(hits.length, 2, "played again: from this machine");
  const second = got.lessons[1].video.wide!.mp4;
  pack.restart();
  assert.equal(readFileSync(await help.videoFile(second), "utf8"), "add-a-file wide", "Help left open over a restart still plays");
  assert.equal(hits.length, 3);
  site.clear(); pack.restart();
  assert.deepEqual(await ids(), ["my-files", "add-a-file"], "after a restart with the site away: the list it has");
  assert.equal(readFileSync(await help.videoFile(path), "utf8"), "my-files wide");
  assert.equal(hits.length, 3);
});

test("an OS with videos of its own keeps only those and never asks; true adds the standard ones, its own first; false never asks", async () => {
  own("ours", "add-a-file");
  list(lesson("add-a-file", 2), lesson("my-files", 1));
  assert.deepEqual(await ids(), ["ours"]);
  assert.deepEqual(hits, []);
  config.help = { standardUrl: url, standard: true };
  assert.deepEqual(await ids(), ["ours", "my-files"], "the answer it has a video for keeps its own");
  const theirs = await wide("my-files");
  rmSync(base, { recursive: true, force: true }); help.forget(); pack.restart(); hits = [];
  config.help = { standardUrl: url, standard: false };
  await assert.rejects(help.videoFile(theirs), (e: any) => e.code === 404);
  const none = await help.shown();
  assert.deepEqual(none.lessons, []);
  assert.match(none.note!, /No how-to videos yet/);
  assert.deepEqual(hits, []);
});

test("a Library that can't be read right now isn't an OS with no videos", async () => {
  list(lesson("my-files", 1));
  const at = config.library.root;
  config.library.root = join(tmp, "not mounted");
  try { assert.deepEqual(await ids(), []); assert.deepEqual(hits, []); } finally { config.library.root = at; }
});

test("one of its own that can't be read right now still counts as its own", async () => {
  own("ours", "add-a-file");
  writeFileSync(join(base, "ours", "lesson.json"), "{ half a f");
  list(lesson("my-files", 1));
  assert.deepEqual(await ids(), []);
  assert.deepEqual(hits, []);
});

test("a Library this server isn't let into isn't an OS with no videos", { skip: process.getuid?.() === 0 && "root is let in everywhere" }, async () => {
  own("ours", "add-a-file");
  list(lesson("my-files", 1));
  chmodSync(lib, 0o000);
  try {
    const got = await help.shown();
    assert.deepEqual(got.lessons, []);
    assert.match(got.note!, /couldn't be read/);
    assert.deepEqual(hits, []);
  } finally { chmodSync(lib, 0o700); }
});

test("no answer from the site: said in plain words, and not asked again on every look", async () => {
  const got = await help.shown();
  assert.deepEqual(got.lessons, []);
  assert.match(got.note!, /couldn't be reached/);
  await help.shown(); await help.shown();
  assert.equal(hits.length, 1);
  list(lesson("my-files", 1));
  help.forget();
  assert.deepEqual((await help.shown(Date.now() + 11 * 60_000)).lessons.map((l) => l.id), ["my-files"], "ten minutes on, it's asked again");
});

test("a list that isn't one, or has wrong files in it, shows nothing wrong", async () => {
  site.set("/v/index.json", Buffer.from("<html>hello</html>"));
  assert.deepEqual(await ids(), []);
  pack.restart();
  const f = up("x", "mp4");
  list(
    lesson("climbs", 1, { files: { "wide.mp4": { ...f, name: "../../index.json" } } }),
    lesson("named-wrong", 2, { files: { "wide.mp4": { ...f, sha256: "0".repeat(64) } } }),
    lesson("too-big", 3, { files: { "wide.mp4": { ...f, size: 9e9 } } }),
    lesson("a-page", 4, { files: { "wide.mp4": { ...f, name: f.name.replace("mp4", "html") } } }),
    lesson("leaves", 5, { link: "https://example.com/" }), lesson("leaves", 6), "junk", null,
  );
  const got = await help.shown();
  assert.deepEqual(got.lessons.map((l) => l.id), ["leaves"]);
  assert.equal(got.lessons[0].link, null, "a link out of the OS is dropped");
});

test("a video that isn't what its list says is never kept: changed, short, cut off, sent elsewhere or gone", async () => {
  list(lesson("my-files", 1));
  const path = await wide("my-files"), at = `/v/files/${path.slice("~standard/".length)}`, real = site.get(at) as Buffer;
  for (const wrong of [Buffer.from("MY-FILES wide"), Buffer.from("short"), Buffer.from("much longer than it should be"), "cut", "away", undefined] as const) {
    if (wrong) site.set(at, wrong); else site.delete(at);
    await assert.rejects(help.videoFile(path), bad);
    assert.deepEqual(pack.kept(), [], "nothing left behind");
  }
  site.set(at, real);
  assert.equal(readFileSync(await help.videoFile(path), "utf8"), "my-files wide", "and it still comes once it's right");
});

test("a kept video that went bad on the disk is fetched again, not played wrong forever", async () => {
  list(lesson("my-files", 1));
  const path = await wide("my-files"), at = await help.videoFile(path);
  writeFileSync(at, "my-files WIDE"); // the same length, as after a power cut
  pack.restart(); hits = [];
  assert.equal(readFileSync(await help.videoFile(path), "utf8"), "my-files wide");
  assert.equal(hits.length, 1);
  await help.videoFile(path);
  assert.equal(hits.length, 1);
});

test("a full disk: the half-written video isn't kept, and it comes once there's room", async () => {
  list(lesson("my-files", 1));
  const path = await wide("my-files"), real = fs.createWriteStream;
  const full = { open: fs.open, close: fs.close, write: (...a: any[]) => a.at(-1)(Object.assign(new Error("no space left"), { code: "ENOSPC" })) };
  fs.createWriteStream = ((p: string, o: object) => real(p, { ...o, fs: full } as any)) as any;
  syncBuiltinESMExports();
  try {
    await assert.rejects(help.videoFile(path), bad);
    await assert.rejects(help.videoFile(path), bad);
  } finally { fs.createWriteStream = real; syncBuiltinESMExports(); }
  assert.deepEqual(pack.kept(), []);
  assert.equal(readFileSync(await help.videoFile(path), "utf8"), "my-files wide");
});

test("only what the list names is served", async () => {
  list(lesson("my-files", 1));
  await help.shown();
  for (const p of ["~standard/", "~standard/index.json", "~standard/../index.json", `~standard/${"0".repeat(32)}.mp4`, "../config.json", "Inbox/x.mp4"]) {
    await assert.rejects(help.videoFile(p), (e: any) => e.code === 404, p);
  }
  assert.deepEqual(hits, ["/v/index.json"]);
});

test("two people pressing play at once share one download, and a page of pictures comes three at a time", async () => {
  list(...Array.from({ length: 8 }, (_, i) => lesson(`topic-${i}`, i + 1)));
  const got = (await help.shown()).lessons;
  slow = 40; hits = [];
  const [a, b] = await Promise.all([help.videoFile(got[0].video.wide!.mp4), help.videoFile(got[0].video.wide!.mp4)]);
  assert.equal(a, b);
  assert.equal(hits.length, 1);
  hits = [];
  let most = 0;
  const watch = setInterval(() => { most = Math.max(most, pack.kept().filter((n) => n.endsWith(".part")).length); }, 2);
  const all = await Promise.all(got.map((l) => help.videoFile(l.video.wide!.poster!)));
  clearInterval(watch);
  assert.ok(all.every((p) => existsSync(p)));
  assert.equal(hits.length, 8);
  assert.ok(most <= 3, `${most} at once`);
  // one that fails gives its place back
  site.clear();
  await Promise.all(got.map((l) => assert.rejects(help.videoFile(l.video.phone!.mp4), bad)));
  await assert.rejects(help.videoFile(got[1].video.phone!.mp4), bad);
});

test("a new list a day later: the old one is shown while it comes, an open page still plays, and videos it dropped go in the end", async () => {
  list(lesson("my-files", 1));
  const first = (await help.shown()).lessons[0], old = await help.videoFile(first.video.wide!.mp4);
  const turn = async (now: number, id: string) => {
    help.forget();
    for (const end = Date.now() + 5000; !(await help.shown(now)).lessons.some((l) => l.id === id); await new Promise((r) => setTimeout(r, 10))) assert.ok(Date.now() < end, "the new list never came");
  };
  list(lesson("add-a-file", 1));
  const later = Date.now() + 25 * 3600_000;
  help.forget();
  assert.deepEqual((await help.shown(later)).lessons.map((l) => l.id), ["my-files"], "nobody waits for it");
  await turn(Date.now(), "add-a-file");
  // a page still open from before the new list plays what it shows, kept or not
  assert.equal(readFileSync(await help.videoFile(first.video.wide!.mp4), "utf8"), "my-files wide");
  pack.restart(); // and over a restart
  assert.equal(readFileSync(await help.videoFile(first.video.phone!.mp4), "utf8"), "my-files phone");
  list(lesson("add-a-file", 1), lesson("third", 2));
  await turn(later + 25 * 3600_000, "third");
  assert.equal(existsSync(old), false, "a list later it's gone");
});

test("where they come from: https, or this machine, and a test never asks the real site", () => {
  config.help = {};
  assert.equal(pack.source(), null, "NODE_ENV=test with no address of its own");
  process.env.NODE_ENV = "production";
  try { assert.equal(String(pack.source()), "https://baselynos.app/help-videos/1/"); } finally { process.env.NODE_ENV = "test"; }
  assert.equal(String(pack.source("https://example.com/videos")), "https://example.com/videos/");
  for (const u of ["http://example.com/v/", "ftp://example.com/", "https://a:b@example.com/", "https://example.com/?x=1", "file:///etc/", "nonsense", 7]) assert.equal(pack.source(u), null, String(u));
});
