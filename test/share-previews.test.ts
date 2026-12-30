// The share page's file previews (server/share-previews.ts, server/share-preview-job.ts, server/share-preview-decode.ts):
// made in a process of their own under a memory cap and one deadline, with ffmpeg told the container and kept to the
// file protocol, a playlist or concat list dressed as a video never decoded, a request and job budget per link and
// visitor, HEAD answered from the file's details, nothing a browser keeps, a still keyed on the file's fingerprint, and
// the cache folder kept tidy (share page review round 1, 2026-12-09).
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { client, configure, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { DEMUXER, MEMORY, MOST_PIXELS, containerOk, ffmpegArgs, ffmpegLimits, imageOk, jobArgv, previewKindOf, scopeArgs } from "../server/share-preview-decode.ts";

const OWNER = "/os/api/projects/alpha";
const linux = process.platform === "linux";
const PRLIMIT = ["/usr/bin/prlimit", "/bin/prlimit", "/usr/sbin/prlimit", "/sbin/prlimit"].find((p) => existsSync(p)) ?? null;
let box: Box, srv: ChildProcess, path = "", alpha = "", log = "";
const shareDir = () => join(box.dir, "data", "share-previews");

// MP4's first box ("ftyp"), so a file passes the container check and reaches the stand-in ffmpeg
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);

/** The stand-in ffmpeg: writes what it was asked, the file it was handed and its memory cap to the log, then answers a
 *  JPEG (or hangs, for the deadline). */
function fakeFfmpeg(dir: string) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "ffmpeg");
  writeFileSync(file, `#!/bin/sh
target=$(readlink /proc/$$/fd/3 2>/dev/null || echo unknown)
mem=$(cat "/sys/fs/cgroup$(cut -d: -f3 /proc/$$/cgroup 2>/dev/null)/memory.max" 2>/dev/null || echo none)
printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$$" "$(ulimit -d)" "$target" "$*" "$mem" >> "$FAKE_FFMPEG_LOG"
case "$target" in *hang*) sleep 60 ;; *slow*) sleep 1 ;; esac
echo "  Duration: 00:00:03.00, start: 0.000000, bitrate: 100 kb/s" >&2
cat "$FAKE_FFMPEG_JPEG"
`);
  chmodSync(file, 0o755);
}
const ffmpegCalls = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => {
  const [pid, data, target, args, memory] = l.split("\t");
  return { pid: Number(pid), data, target, args, memory };
}) : []);

const get = async (p: string, init: RequestInit = {}) => {
  const res = await fetch(box.base + p, { redirect: "manual", ...init });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
};
const page = async () => (await get(path)).body.toString("utf8");
async function until(p: string, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const r = await get(p);
    if (r.status === 200) return r;
  }
  throw new Error(`never made: ${p}`);
}
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  box = await sandbox();
  alpha = join(box.dir, "Projects", "Alpha");
  for (const f of ["Shared", "Docs/Spëcs", "Chats"]) mkdirSync(join(alpha, f), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Corner Bakery Refresh" }));
  const png = await sharp({ create: { width: 640, height: 400, channels: 3, background: "#3070c0" } }).png().toBuffer();
  writeFileSync(join(alpha, "Shared", "flyer.png"), png);
  writeFileSync(join(alpha, "Docs", "Spëcs", "Café menu – v2.png"), png);
  writeFileSync(join(alpha, "Shared", `${"a-very-long-file-name-".repeat(8)}end.png`), png);
  writeFileSync(join(alpha, "Shared", "clip.mp4"), MP4);
  // dressed as videos: an HLS playlist and an ffmpeg concat list naming a private file
  writeFileSync(join(alpha, "Shared", "playlist.mp4"), "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:10,\nfile:///etc/passwd\n");
  writeFileSync(join(alpha, "Shared", "concat.mov"), `ffconcat version 1.0\nfile '${join(alpha, "Chats", "secret.mp4")}'\n`);
  writeFileSync(join(alpha, "Shared", "list.webm"), "ffconcat version 1.0\nfile 'x.webm'\n");
  // a picture with more pixels than a job decodes (a solid colour, so the file itself is small)
  writeFileSync(join(alpha, "Shared", "huge.png"), await sharp({ create: { width: 8000, height: 6000, channels: 3, background: "#808080" } }).png().toBuffer());
  // named .png, but a GIF inside
  writeFileSync(join(alpha, "Shared", "liar.png"), await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toBuffer());

  const fake = join(box.dir, "fake-bin");
  fakeFfmpeg(fake);
  log = join(box.dir, "ffmpeg.log");
  const jpeg = join(box.dir, "frame.jpg");
  writeFileSync(jpeg, await sharp({ create: { width: 320, height: 240, channels: 3, background: "#c04030" } }).jpeg().toBuffer());
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }] }; });
  srv = await start(box, { PATH: `${fake}:${process.env.PATH}`, FAKE_FFMPEG_LOG: log, FAKE_FFMPEG_JPEG: jpeg, BWOS_SHARE_PREVIEW_SECONDS: "3" });
  const share = (await client(box).put(OWNER + "/share", { enabled: true, showFiles: true, folders: ["Shared", "Docs"] })).data;
  assert.ok(share.token, JSON.stringify(share));
  path = "/share/p/" + share.token;
});
after(async () => {
  await stop(srv);
  rmSync(box.dir, { recursive: true, force: true });
});

test("the rules: only the page's formats, each checked against its own first bytes; ffmpeg told the container and kept to files", () => {
  assert.deepEqual(["a.mp4", "a.MOV", "a.webm", "a.png", "a.jpeg", "a.txt", "a.m3u8", "a.mkv", "a"].map(previewKindOf),
    ["video", "video", "video", "image", "image", null, null, null, null]);
  assert.equal(containerOk("a.mp4", MP4), true);
  assert.equal(containerOk("a.webm", Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0])), true);
  for (const [name, text] of [["a.mp4", "#EXTM3U\n#EXTINF:10,\nhttp://example.test/x.ts\n"], ["a.mov", "ffconcat version 1.0\nfile '/etc/passwd'\n"],
    ["a.webm", "ffconcat version 1.0\nfile 'a.webm'\n"], ["a.mp4", "file '/etc/passwd'\nfile 'b'"], ["a.mp4", "<?xml version=\"1.0\"?><MPD>"], ["a.webm", MP4.toString("latin1")]]) {
    assert.equal(containerOk(name, Buffer.from(text, "latin1")), false, `${name}: ${text.slice(0, 20)}`);
  }
  assert.equal(imageOk("a.png", Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\0", "latin1")), true);
  assert.equal(imageOk("a.png", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), false);
  assert.equal(imageOk("a.jpg", Buffer.from("GIF89a\0\0\0\0\0\0", "latin1")), false);
  const args = ffmpegArgs("mov", 1, "/proc/self/fd/3");
  const before = (flag: string) => args.indexOf(flag) < args.indexOf("-i") && args.indexOf(flag) >= 0;
  assert.deepEqual([args[args.indexOf("-f") + 1], args[args.indexOf("-protocol_whitelist") + 1], args[args.indexOf("-enable_drefs") + 1]], ["mov", "file", "0"]);
  for (const flag of ["-f", "-protocol_whitelist", "-enable_drefs", "-max_pixels", "-threads"]) assert.ok(before(flag), `${flag} applies to the input`);
  assert.equal(args[args.indexOf("-max_pixels") + 1], String(MOST_PIXELS));
  assert.ok(!ffmpegArgs("matroska", 0, "x").includes("-enable_drefs"));
  assert.throws(() => ffmpegArgs("hls", 0, "x"));
  assert.throws(() => ffmpegArgs("concat", 0, "x"));
  assert.ok(!Object.values(DEMUXER).some((d) => ["hls", "concat", "dash", "image2", "tee"].includes(d)));
});

test("a video's still comes from ffmpeg in a job of its own: told the container, files only, one thread, under the memory cap", async () => {
  await page(); // the page asks for its previews
  await until(path + "/preview/clip.mp4");
  const call = ffmpegCalls().find((c) => c.target.endsWith("/Shared/clip.mp4") || c.target === "unknown");
  assert.ok(call, JSON.stringify(ffmpegCalls()));
  for (const words of ["-f mov", "-protocol_whitelist file", "-enable_drefs 0", "-threads 1", "-filter_threads 1", `-max_pixels ${MOST_PIXELS}`, "-map 0:v:0 -an -sn -dn -frames:v 1"]) {
    assert.ok(call.args.includes(words), `${words} in: ${call.args}`);
  }
  assert.ok(call.args.indexOf("-f mov") < call.args.indexOf(" -i "), "the container is named for the input");
  if (linux) {
    assert.equal(call.data, String(512 * 1024), "ffmpeg runs under the 512 MB data cap (prlimit)");
    assert.ok(call.target.endsWith("/Shared/clip.mp4"), "ffmpeg reads the descriptor the link opened");
    // where this user can make a systemd scope, the whole job (ffmpeg too) has one 512 MB memory cap; the OS says which
    const said = (srv as any).bwosLog() as string;
    if (said.includes("share previews run in a systemd scope")) assert.equal(call.memory, String(512 * 1024 * 1024), "one memory cap for the whole job");
    else assert.match(said, /share previews run under prlimit only/);
  }
  const html = await page();
  assert.match(html, /<img src="[^"]+\/preview\/clip\.mp4\?v=[a-f0-9]{12}" alt=""><span class="corner-chip">Video · 0:03<\/span>/);
});

test("a playlist, a concat list or a picture in disguise is never decoded, and never gets a preview", async () => {
  await page();
  for (const name of ["playlist.mp4", "concat.mov", "list.webm", "huge.png", "liar.png"]) await get(`${path}/preview/${name}`);
  await settle(4000);
  const targets = ffmpegCalls().map((c) => c.target);
  for (const name of ["playlist.mp4", "concat.mov", "list.webm"]) {
    if (linux) assert.ok(!targets.some((t) => t.endsWith(name)), `${name} never reached ffmpeg`);
    assert.equal((await get(`${path}/preview/${name}`)).status, 404, name);
  }
  // too many pixels, or not what its name says: no preview, and the failure is remembered (not tried on every page)
  for (const name of ["huge.png", "liar.png"]) assert.equal((await get(`${path}/preview/${name}`)).status, 404, name);
  assert.ok(readdirSync(shareDir()).filter((n) => n.endsWith(".fail")).length >= 5);
  assert.ok(!(await page()).includes("/preview/huge.png"));
});

test("one deadline for the whole job: a decoder that hangs is killed with its job, and the next job goes on", { skip: !linux && "the stand-in reads /proc" }, async () => {
  writeFileSync(join(alpha, "Shared", "hang-clip.mp4"), MP4);
  await get(path + "/preview/hang-clip.mp4");
  for (const end = Date.now() + 5000; Date.now() < end && !ffmpegCalls().some((c) => c.target.endsWith("hang-clip.mp4")); await settle(100));
  const hung = ffmpegCalls().find((c) => c.target.endsWith("hang-clip.mp4"));
  assert.ok(hung, "it started");
  await settle(5000); // 3 s a job here, then its process group is killed
  assert.throws(() => process.kill(hung.pid, 0), /ESRCH/, "ffmpeg is gone");
  assert.equal((await get(path + "/preview/hang-clip.mp4")).status, 404);
  await until(path + "/preview/flyer.png");
});

test("two requests at once make one job: a job that's running keeps its slot", { skip: !linux && "the stand-in reads /proc" }, async () => {
  writeFileSync(join(alpha, "Shared", "slow-clip.mp4"), MP4);
  await Promise.all(Array.from({ length: 6 }, () => get(path + "/preview/slow-clip.mp4")));
  await settle(400);
  await Promise.all(Array.from({ length: 6 }, () => get(path + "/preview/slow-clip.mp4")));
  await page();
  await until(path + "/preview/slow-clip.mp4");
  await Promise.all(Array.from({ length: 3 }, () => get(path + "/preview/slow-clip.mp4")));
  await settle(300);
  assert.equal(ffmpegCalls().filter((c) => c.target.endsWith("slow-clip.mp4")).length, 1);
});

test("HEAD answers like GET without a body, reads only the file's details, and never starts a job", async () => {
  const flyer = await until(path + "/preview/flyer.png");
  const head = await get(path + "/preview/flyer.png", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  for (const h of ["content-type", "content-length", "cache-control", "content-security-policy", "x-content-type-options", "cross-origin-resource-policy"]) {
    assert.equal(head.headers.get(h), flyer.headers.get(h), h);
  }
  assert.equal(Number(head.headers.get("content-length")), flyer.body.length);
  for (const p of ["", "/view/flyer.png", "/files/flyer.png", "/fonts/body-400.woff2"]) {
    const [g, h] = [await get(path + p), await get(path + p, { method: "HEAD" })];
    assert.equal(h.status, g.status, p);
    assert.equal(h.body.length, 0, p);
    for (const name of ["content-type", "cache-control", "content-security-policy"]) assert.equal(h.headers.get(name), g.headers.get(name), `${p} ${name}`);
  }
  // a preview not made yet: HEAD says so and starts nothing
  writeFileSync(join(alpha, "Shared", "fresh.png"), await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } }).png().toBuffer());
  assert.equal((await get(path + "/preview/fresh.png", { method: "HEAD" })).status, 404);
  assert.equal((await get(path, { method: "HEAD" })).status, 200, "a HEAD of the page starts nothing either");
  await settle(2000);
  assert.equal((await get(path + "/preview/fresh.png", { method: "HEAD" })).status, 404, "nothing was made");
  unlinkSync(join(alpha, "Shared", "fresh.png"));
});

test("previews, faces and logos go out private, no-store: a link turned off stops showing them at once", async () => {
  for (const p of ["/preview/flyer.png", "/fonts/body-400.woff2"]) {
    const r = await get(path + p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("cache-control"), "private, no-store", p);
  }
});

test("a still is for one version of the file: a ?v= that doesn't match is refused, and a file changed in place gets a new one", async () => {
  const first = await until(path + "/preview/flyer.png");
  const v = /\/preview\/flyer\.png\?v=([a-f0-9]{12})/.exec(await page())![1];
  assert.equal((await get(`${path}/preview/flyer.png?v=${v}`)).status, 200);
  assert.equal((await get(`${path}/preview/flyer.png?v=000000000000`)).status, 404);
  // the same name and length, the modified time put back: only its changed time says it's another file
  const file = join(alpha, "Shared", "flyer.png"), st = statSync(file);
  let other = Buffer.alloc(0);
  for (const colour of ["#30c070", "#c03070", "#7030c0", "#c07030", "#30c0c0", "#101010", "#fefefe"]) {
    other = await sharp({ create: { width: 640, height: 400, channels: 3, background: colour } }).png().toBuffer();
    if (other.length === st.size) break;
  }
  assert.equal(other.length, st.size, "same length (a solid colour)");
  writeFileSync(file, other);
  utimesSync(file, st.atime, st.mtime);
  assert.equal((await get(`${path}/preview/flyer.png?v=${v}`)).status, 404, "the old version's still isn't the new file's");
  const again = await until(path + "/preview/flyer.png");
  assert.notDeepEqual(again.body, first.body);
  const v2 = /\/preview\/flyer\.png\?v=([a-f0-9]{12})/.exec(await page())![1];
  assert.notEqual(v2, v);
});

test("nested Unicode paths and long names get previews; a file that vanishes is a plain 404", async () => {
  const html = await page();
  const nested = `${path}/preview/${encodeURIComponent("Docs/Spëcs/Café menu – v2.png")}`;
  assert.ok(html.includes(`<p class="folder">Docs / Spëcs</p>`), "its folder named");
  assert.ok(html.includes("<h3 class=\"deliv-title\">Café menu – v2</h3>"));
  assert.equal((await until(nested)).headers.get("content-type"), "image/webp");
  const long = `${"a-very-long-file-name-".repeat(8)}end.png`;
  assert.equal((await until(`${path}/preview/${encodeURIComponent(long)}`)).status, 200);
  assert.ok(html.includes(`<h3 class="deliv-title">${("a very long file name ".repeat(8) + "end").replace(/^a/, "A")}</h3>`));
  // gone between the page and the request
  writeFileSync(join(alpha, "Shared", "brief.png"), await sharp({ create: { width: 40, height: 40, channels: 3, background: "#000" } }).png().toBuffer());
  assert.ok((await page()).includes("brief.png"));
  unlinkSync(join(alpha, "Shared", "brief.png"));
  const gone = await get(path + "/preview/brief.png");
  assert.equal(gone.status, 404);
  assert.notEqual(gone.headers.get("content-type"), "image/webp");
  assert.equal((await get(path)).status, 200, "the page still answers");
});

test("the cache folder is kept: old failure marks and leftover temporary files go, and one limit covers every entry", async () => {
  const d = shareDir(), old = new Date(Date.now() - 7 * 3600_000);
  const hex = (i: number) => i.toString(16).padStart(64, "0");
  writeFileSync(join(d, `${hex(1)}.webp.123.456.tmp`), "x");
  utimesSync(join(d, `${hex(1)}.webp.123.456.tmp`), old, old);
  writeFileSync(join(d, `${hex(2)}.fail`), "{}");
  utimesSync(join(d, `${hex(2)}.fail`), old, old);
  writeFileSync(join(d, "stray-file"), "x");
  for (let i = 100; i < 1700; i++) {
    writeFileSync(join(d, `${hex(i)}.webp`), "RIFF");
    utimesSync(join(d, `${hex(i)}.webp`), old, old);
  }
  // any job runs the housekeeping after it, whatever happens to it
  writeFileSync(join(alpha, "Shared", "kick.png"), await sharp({ create: { width: 30, height: 30, channels: 3, background: "#123456" } }).png().toBuffer());
  await until(path + "/preview/kick.png");
  await settle(300);
  const names = readdirSync(d);
  assert.ok(!names.some((n) => n.endsWith(".tmp")), "no leftover temporary file");
  assert.ok(!names.includes(`${hex(2)}.fail`), "an old failure mark is forgotten");
  assert.ok(!names.includes("stray-file"));
  const keys = new Set(names.map((n) => n.slice(0, 64)));
  assert.ok(keys.size <= 1500, `${keys.size} entries`);
  assert.equal((await get(path + "/preview/kick.png")).status, 200, "the newest stays");
});

test("previews asked for again and again (a page with no-store, reloaded) are never refused; the page still answers", async () => {
  // (the share link's own limits count every request alike, server/share-limits.ts; test/share-limits.test.ts)
  const many = await Promise.all(Array.from({ length: 260 }, () => get(path + "/preview/flyer.png")));
  assert.deepEqual(many.filter((r) => r.status !== 200).map((r) => r.status), []);
  assert.equal((await get(path)).status, 200);
});

test("one read budget for a video's job: what the first try read is taken off the second's", { skip: !linux && "the kernel's read count is Linux's" }, async () => {
  const dir = join(box.dir, "budget");
  mkdirSync(dir, { recursive: true });
  const reads = join(dir, "reads.log"), video = join(dir, "big.mp4");
  // a stand-in ffmpeg that reads its file a megabyte every 10 ms: 40 MB on the first try (then gives up), on and on on
  // the second, saying how far it got after each
  writeFileSync(join(dir, "ffmpeg"), `#!/usr/bin/perl
my $ss = "?"; for (my $i = 0; $i < @ARGV; $i++) { $ss = $ARGV[$i + 1] if $ARGV[$i] eq "-ss"; }
open(my $f, "<&=", 3) or exit 2; binmode $f; sysseek($f, 0, 0);
open(my $log, ">>", $ENV{FAKE_FFMPEG_LOG}) or exit 2; my $old = select($log); $| = 1; select($old);
my ($n, $buf) = (0, "");
while (1) {
  my $got = sysread($f, $buf, 1048576);
  if (!$got) { sysseek($f, 0, 0); next; }
  $n++; print $log "$ss $n\\n";
  exit 1 if $ss eq "1" && $n >= 40;
  select(undef, undef, undef, 0.01);
}
`);
  chmodSync(join(dir, "ffmpeg"), 0o755);
  writeFileSync(video, MP4);
  truncateSync(video, 64 * 1024 * 1024);
  const fd = openSync(video, "r");
  try {
    const job = spawn(process.execPath, [join(import.meta.dirname, "..", "server", "share-preview-job.ts"), "video", "big.mp4", "8", PRLIMIT!], {
      cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "ignore", fd],
      env: { PATH: `${dir}:${process.env.PATH}`, HOME: box.dir, NODE_ENV: "test", BWOS_SHARE_READ_MAX: String(50 * 1024 * 1024), FAKE_FFMPEG_LOG: reads },
    });
    let out = "";
    job.stdout!.on("data", (d) => (out += d));
    await new Promise((r) => job.once("close", r));
    const lines = readFileSync(reads, "utf8").split("\n").filter(Boolean).map((l) => l.split(" "));
    const most = (ss: string) => Math.max(0, ...lines.filter(([s]) => s === ss).map(([, n]) => Number(n)));
    assert.equal(most("1"), 40, "the first try read its 40 MB");
    assert.ok(most("0") >= 4 && most("0") <= 14, `the second try got what was left of 50 MB, not 50 MB of its own: it read ${most("0")} MB`);
    assert.match(out, /refused/);
  } finally { closeSync(fd); }
});

test("when the OS stops, a preview job still running is ended with everything it started, and nothing is left behind", { skip: !linux && "the stand-in reads /proc" }, async () => {
  const b = await sandbox();
  try {
    const shop = join(b.dir, "Projects", "Alpha");
    mkdirSync(join(shop, "Shared"), { recursive: true });
    writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Bakery" }));
    writeFileSync(join(shop, "Shared", "clip.mp4"), MP4);
    const bin = join(b.dir, "fake-bin"), pids = join(b.dir, "pids.log");
    mkdirSync(bin);
    // a stand-in ffmpeg that starts a child of its own (the job's grandchild), then waits
    writeFileSync(join(bin, "ffmpeg"), `#!/bin/sh\nsleep 300 &\necho "$$ $!" >> "$FAKE_FFMPEG_LOG"\nsleep 300\n`);
    chmodSync(join(bin, "ffmpeg"), 0o755);
    configure(b, (c) => { c.projects = { roots: [{ path: join(b.dir, "Projects"), kind: "client" }] }; });
    const s2 = await start(b, { PATH: `${bin}:${process.env.PATH}`, FAKE_FFMPEG_LOG: pids, BWOS_SHARE_PREVIEW_SECONDS: "60" });
    let running: number[] = [];
    try {
      const token = (await client(b).put(OWNER + "/share", { enabled: true, showFiles: true })).data.token;
      await fetch(`${b.base}/share/p/${token}/preview/clip.mp4`);
      for (const end = Date.now() + 10_000; Date.now() < end && !existsSync(pids); await settle(100));
      running = readFileSync(pids, "utf8").trim().split(/\s+/).map(Number);
      assert.equal(running.length, 2);
      for (const pid of running) process.kill(pid, 0); // both running
    } finally { await stop(s2); }
    const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };
    for (const end = Date.now() + 3000; Date.now() < end && !running.every(gone); await settle(100));
    assert.ok(running.every(gone), `still running after the OS stopped: ${running.filter((p) => !gone(p)).join(", ")}`);
  } finally { rmSync(b.dir, { recursive: true, force: true }); }
});

// ── The job starts on any Node (Node 26 can't start under a data limit), and a job that can't start says so ──
const JOB = join(import.meta.dirname, "..", "server", "share-preview-job.ts");
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";
/** systemd-run, when this user can make a scope here (as the OS finds it), else null. */
function scopeHere(): string | null {
  const bin = ["/usr/bin/systemd-run", "/bin/systemd-run"].find((p) => existsSync(p));
  if (!linux || !bin) return null;
  const env = { PATH: SYSTEM_PATH, HOME: process.env.HOME ?? "/", XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid!()}` };
  return spawnSync(bin, [...scopeArgs(), "true"], { env, stdio: "ignore", timeout: 5000 }).status === 0 ? bin : null;
}
/** Runs one job under the exact command the OS gives it (jobArgv), with the system's own ffmpeg, and returns its answer. */
function runReal(kind: "probe" | "image" | "video", name: string, fd: number | null, scope: string | null): Promise<{ answer: any; code: number | null; signal: string | null; err: string }> {
  const argv = jobArgv({ node: process.execPath, job: JOB, kind, name, seconds: 20, linux, prlimit: PRLIMIT, scope })!;
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe", fd ?? "ignore"],
      env: { PATH: SYSTEM_PATH, HOME: process.env.HOME ?? "/", LANG: "C.UTF-8", UV_THREADPOOL_SIZE: "1", VIPS_CONCURRENCY: "1",
        ...(scope ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid!()}` } : {}) },
    });
    let out = "", err = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (err += d));
    child.once("close", (code, signal) => {
      let answer: any = null;
      try { answer = JSON.parse(out); } catch { /* none */ }
      resolve({ answer, code, signal, err });
    });
  });
}

test("the job command starts and answers under its limits on this Node: the job has no data cap, ffmpeg has", { skip: linux && !PRLIMIT && "no prlimit here" }, async () => {
  // the command: on Linux prlimit's CPU limit and no core file for the job, never --data; the data cap is ffmpeg's
  const plain = jobArgv({ node: process.execPath, job: JOB, kind: "probe", name: "probe", seconds: 20, linux: true, prlimit: "/usr/bin/prlimit", scope: null })!;
  const nodeAt = plain.indexOf(process.execPath);
  assert.deepEqual(plain.slice(0, nodeAt), ["/usr/bin/prlimit", "--core=0", "--cpu=40", "--"]);
  assert.ok(!plain.some((a) => a.startsWith("--data")), "the Node job is never under a data limit");
  assert.equal(plain.at(-1), "/usr/bin/prlimit", "the job is handed prlimit for ffmpeg");
  assert.deepEqual(ffmpegLimits(20), [`--data=${MEMORY}`, "--core=0", "--cpu=40", "--"]);
  const scoped = jobArgv({ node: process.execPath, job: JOB, kind: "probe", name: "probe", seconds: 20, linux: true, prlimit: "/usr/bin/prlimit", scope: "/usr/bin/systemd-run" })!;
  assert.ok(scoped.includes(`MemoryMax=${MEMORY}`) && scoped.includes("MemorySwapMax=0"));
  assert.equal(jobArgv({ node: "n", job: "j", kind: "image", name: "a.png", seconds: 1, linux: true, prlimit: null, scope: null }), null, "no prlimit on Linux: no job");

  // and it really starts, with and (where this user can make one) inside a scope, on the Node running this test
  const scope = scopeHere();
  for (const s of scope ? [null, scope] : [null]) {
    const probe = await runReal("probe", "probe", null, s);
    assert.deepEqual(probe.answer, { probe: true }, `probe (${s ? "scope" : "prlimit"}) on ${process.version}: ${probe.code} ${probe.signal} ${probe.err.slice(-500)}`);
    const pic = join(box.dir, "real.png");
    writeFileSync(pic, await sharp({ create: { width: 900, height: 600, channels: 3, background: "#2050a0" } }).png().toBuffer());
    const fd = openSync(pic, "r");
    try {
      const image = await runReal("image", "real.png", fd, s);
      assert.ok(image.answer?.webp, `image: ${JSON.stringify(image.answer)} ${image.err.slice(-500)}`);
      assert.equal((await sharp(Buffer.from(image.answer.webp, "base64")).metadata()).format, "webp");
    } finally { closeSync(fd); }
    // a real video through the system's own ffmpeg, under the data cap
    if (linux && existsSync("/usr/bin/ffmpeg")) {
      const video = join(box.dir, "real.mp4");
      if (!existsSync(video)) {
        const made = spawnSync("/usr/bin/ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:duration=2:rate=24", "-c:v", "libx264", "-pix_fmt", "yuv420p", video], { stdio: "ignore", timeout: 60_000 });
        assert.equal(made.status, 0, "made a test video");
      }
      const vfd = openSync(video, "r");
      try {
        const still = await runReal("video", "real.mp4", vfd, s);
        assert.ok(still.answer?.webp, `video: ${JSON.stringify(still.answer)} ${still.err.slice(-500)}`);
        assert.ok(Math.abs(still.answer.duration - 2) < 0.2, String(still.answer.duration));
      } finally { closeSync(vfd); }
    }
  }
});

test("a job that can't start: one self-test, one plain line in the log, plain cards, and no job after it", async () => {
  const b = await sandbox();
  try {
    const shop = join(b.dir, "Projects", "Alpha");
    mkdirSync(join(shop, "Shared"), { recursive: true });
    writeFileSync(join(shop, "project.json"), JSON.stringify({ name: "Corner Bakery" }));
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#30a070" } }).png().toBuffer();
    for (const n of ["one.png", "two.png", "three.png"]) writeFileSync(join(shop, "Shared", n), png);
    // a Node that dies as it starts, the way Node 26 did under the old data cap
    const calls = join(b.dir, "node-calls.log"), dead = join(b.dir, "dead-node");
    writeFileSync(dead, `#!/bin/sh\necho "$*" >> "${calls}"\necho "# Fatal process out of memory: Failed to reserve virtual memory for CodeRange" >&2\nkill -TRAP $$\n`);
    chmodSync(dead, 0o755);
    configure(b, (c) => { c.projects = { roots: [{ path: join(b.dir, "Projects"), kind: "client" }] }; });
    const s2 = await start(b, { BWOS_SHARE_PREVIEW_NODE: dead, BWOS_SHARE_PREVIEW_SECONDS: "3" });
    try {
      const token = (await client(b).put(OWNER + "/share", { enabled: true, showFiles: true })).data.token;
      const at = `${b.base}/share/p/${token}`;
      const started = Date.now();
      assert.equal((await fetch(at)).status, 200);
      assert.ok(Date.now() - started < 5000, "the page doesn't wait for previews");
      for (const end = Date.now() + 10_000; Date.now() < end && !/share previews off/.test(logOf(s2)); await settle(100));
      // more pages and more previews asked for: nothing more is started
      for (let i = 0; i < 3; i++) {
        const html = await (await fetch(at)).text();
        assert.ok(!html.includes("<img"), "plain cards");
        for (const n of ["one.png", "two.png", "three.png"]) assert.equal((await fetch(`${at}/preview/${n}`)).status, 404, n);
      }
      await settle(1500);
      const lines = logOf(s2).split("\n").filter((l) => l.includes("share previews off"));
      assert.equal(lines.length, 1, logOf(s2));
      assert.match(lines[0], /the preview job can't start on this machine \(ended by SIGTRAP/);
      assert.match(lines[0], /Failed to reserve virtual memory for CodeRange/);
      assert.equal(readFileSync(calls, "utf8").trim().split("\n").length, 1, "one self-test, no job after it");
      assert.match(readFileSync(calls, "utf8"), / probe probe /);
    } finally { await stop(s2); }
  } finally { rmSync(b.dir, { recursive: true, force: true }); }
});

test("a job that ends without an answer says so in one line, without the file's name", { skip: !linux && "the stand-in reads /proc" }, async () => {
  writeFileSync(join(alpha, "Shared", "hang-again.mp4"), MP4);
  await get(`${path}/preview/hang-again.mp4`);
  const said = () => ((srv as any).bwosLog() as string).split("\n").filter((l) => l.includes("ended without an answer"));
  const before = said().length;
  for (const end = Date.now() + 10_000; Date.now() < end && said().length === before; await settle(100));
  assert.equal(said().length, before + 1, said().join("\n"));
  assert.match(said().at(-1)!, /^bwos: a share preview job ended without an answer \(no answer within 4 s\)$/);
  assert.ok(!((srv as any).bwosLog() as string).includes("hang-again"), "the file's name isn't in the log");
});
