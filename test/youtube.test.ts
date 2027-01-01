// YouTube downloads against the real server, with a fake yt-dlp (test/fixtures/fake-ytdlp.mjs), a fake Whisper service
// and a fake helper CLI for the tags — plus the pure parsing half (server/youtube-parse.ts) on its own.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { client, logOf, sandbox, start, stop, TOKEN, AGENT_KEY, type Box } from "./helpers.ts";
import * as P from "../server/youtube-parse.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const FAKE = join(FIX, "fake-ytdlp.mjs"), HELPER = join(FIX, "fake-yt-helper.mjs");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, whisper: Server, whisperUrl = "", env: Record<string, string> = {};
const W = { mode: "ok" as "ok" | "fail" | "down", calls: 0, lastFilename: "" };
const files = { log: "", spec: "", helperLog: "", helperMode: "" };
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

const SPEC: Record<string, any> = {
  tinyVideo01: { captions: "manual" },
  slashTitle1: { captions: "manual", title: 'What\'s new: GPT/Claude? <2026> "live"', channel: "Two  Minute | Papers", upload_date: "20250101" },
  autoCapt002: { captions: "auto" },
  noCaptions3: { captions: "none", language: "de" },
  capFail0004: { captions: "manual", captionsFail: true },
  tooLong0005: { duration: 3600 },
  tooBig00006: { size: 200 * 1024 ** 2 },
  liveNow0007: { live: true },
  botCheck008: { fail: "bot" },
  slowDown009: { steps: 60, stepMs: 60 },
  queued00010: { captions: "manual" },
  mpeg4Vid011: { captions: "manual", codec: "mpeg4" },
  overCap0012: { reportBytes: 20 * 1024 ** 2, size: 100_000 },
  whisperDn13: { captions: "none" },
  tagsMessy14: { captions: "manual" },
  restartMe15: { steps: 200, stepMs: 50 },
  afterRst016: { captions: "manual" },
  viaCodex017: { captions: "manual" },
  projectDl18: { captions: "manual" },
  agentDl0019: { captions: "manual" },
};

const until = async <T,>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000) => {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - t > ms) throw new Error("timed out waiting: " + JSON.stringify(v).slice(0, 1200));
    await new Promise((r) => setTimeout(r, 50));
  }
};
const job = (id: string) => api.get(`/os/api/youtube/jobs/${id}`).then((r) => r.data);
const FINAL = ["done", "failed", "canceled"];
const settled = (id: string) => until(() => job(id), (j) => FINAL.includes(j.state) && (j.state !== "done" || (!["pending", "working"].includes(j.transcript.state) && !["pending", "working"].includes(j.tags.state))));
const go = async (id: string, extra: Record<string, unknown> = {}) => {
  const r = await api.post("/os/api/youtube/jobs", { url: `https://www.youtube.com/watch?v=${id}`, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
const calls = () => readFileSync(files.log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const argvFor = (id: string, kind: "probe" | "download" | "captions") => calls().filter((c) => c.argv && c.argv.at(-1)?.endsWith(`v=${id}`)).map((c) => c.argv as string[])
  .filter((a) => (kind === "probe" ? a.includes("-J") : kind === "captions" ? a.includes("--skip-download") : !a.includes("-J") && !a.includes("--skip-download")));
const helperCalls = () => existsSync(files.helperLog) ? readFileSync(files.helperLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const dead = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

before(async () => {
  whisper = createServer((req, res) => {
    if (req.url === "/health") { res.end(JSON.stringify({ ok: true })); return; }
    if (W.mode === "down") { req.socket.destroy(); return; }
    let body = "";
    req.on("data", (d) => (body += d.toString("latin1"))).on("end", () => {
      W.calls++;
      W.lastFilename = body.match(/filename="([^"]+)"/)?.[1] ?? "";
      if (W.mode === "fail") { res.writeHead(500); res.end(JSON.stringify({ detail: "CUDA out of memory" })); return; }
      res.end(JSON.stringify({ success: true, text: "Hallo zusammen. Heute bauen wir einen Agenten.", language: "de", duration: 42, model: "large-v3", device: "cuda",
        segments: [{ start: 0, end: 2, text: " Hallo zusammen." }, { start: 2.5, end: 5, text: " Heute bauen wir einen Agenten." }] }));
    });
  });
  await new Promise<void>((r) => whisper.listen(0, "127.0.0.1", () => r()));
  whisperUrl = `http://127.0.0.1:${(whisper.address() as any).port}`;
  box = await sandbox();
  const cfg = JSON.parse(readFileSync(join(box.dir, "config.json"), "utf8"));
  cfg.youtube = { maxMinutes: 10, maxGB: 0.05 };
  writeFileSync(join(box.dir, "config.json"), JSON.stringify(cfg));
  Object.assign(files, { log: join(box.dir, "ytdlp.log"), spec: join(box.dir, "spec.json"), helperLog: join(box.dir, "helper.log"), helperMode: join(box.dir, "helper-mode") });
  writeFileSync(files.spec, JSON.stringify(SPEC));
  writeFileSync(files.helperMode, "good");
  if (hasFfmpeg) {
    const mk = (out: string, vcodec: string[]) => spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000", "-t", "2", ...vcodec, "-c:a", "aac", "-shortest", join(box.dir, out)]);
    mk("tiny.mp4", ["-c:v", "libx264", "-pix_fmt", "yuv420p"]);
    mk("mpeg4.mp4", ["-c:v", "mpeg4"]);
  }
  env = {
    BWOS_YTDLP: FAKE, FAKE_YTDLP_LOG: files.log, FAKE_YTDLP_SPEC: files.spec, FAKE_YTDLP_MP4: join(box.dir, "tiny.mp4"), FAKE_YTDLP_MPEG4: join(box.dir, "mpeg4.mp4"),
    BWOS_WHISPER_URL: whisperUrl, BWOS_CODEX_BIN: HELPER, BWOS_CLAUDE_BIN: HELPER, FAKE_HELPER_LOG: files.helperLog, FAKE_HELPER_MODE: files.helperMode,
  };
  srv = await start(box, env);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); whisper?.close(); });

// ── The pure half ──────────────────────────────────────
test("only single YouTube videos are accepted; everything else is refused before yt-dlp sees it", () => {
  const ok = (s: string) => { const r = P.parseVideoUrl(s); assert.ok("id" in r, `${s}: ${JSON.stringify(r)}`); return r as { id: string; url: string; short: boolean }; };
  assert.equal(ok("https://youtu.be/dQw4w9WgXcQ?si=abc123&t=42").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(ok("https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=share").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(ok("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&index=4").id, "dQw4w9WgXcQ", "a video inside a playlist downloads just the video");
  assert.equal(ok("https://www.youtube.com/shorts/-abcdefghij").short, true);
  assert.equal(ok("youtube.com/watch?v=dQw4w9WgXcQ").id, "dQw4w9WgXcQ");
  assert.equal(ok("https://www.youtube.com/watch?v=dQw4w9WgXcQ&x=$(touch%20/tmp/pwned)").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  for (const [bad, why] of [
    ["", /paste/], ["--exec 'rm -rf ~'", /isn't a YouTube link/], ["-o/etc/passwd", /isn't a YouTube link/], ["https://vimeo.com/123", /only YouTube/],
    ["https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ", /only YouTube/], ["https://youtube.com:8443/watch?v=dQw4w9WgXcQ", /only YouTube/],
    ["https://user:pw@youtube.com/watch?v=dQw4w9WgXcQ", /only YouTube/], ["javascript:alert(1)", /isn't|only/], ["file:///etc/passwd", /only YouTube/],
    ["https://www.youtube.com/playlist?list=PL123", /playlist/], ["https://www.youtube.com/@bruceworks", /channel/], ["https://www.youtube.com/channel/UC123/videos", /channel/],
    ["https://www.youtube.com/watch?v=short", /valid video id/], ["https://www.youtube.com/watch?v=dQw4w9WgXcQ%20--exec", /valid video id/], ["https://www.youtube.com/results?search_query=ai", /isn't a video/],
  ] as const) {
    const r = P.parseVideoUrl(bad);
    assert.ok("error" in r, `should refuse ${bad}`);
    assert.match((r as any).error, why, bad);
  }
});

test("rolling auto-captions become each line once, in timestamped paragraphs under the video's chapters", () => {
  const auto = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n\nso<00:00:00.500><c> today</c>\n\n00:00:02.000 --> 00:00:02.010\nso today\n \n\n00:00:02.010 --> 00:00:04.000\nso today\nwe<00:00:02.5><c> build</c>\n\n00:01:04.000 --> 00:01:06.000\nwe build\nit&#39;s &amp; done.\n";
  const lines = P.vttLines(auto);
  assert.deepEqual(lines.map((l) => l.text), ["so today", "we build", "it's & done."]);
  assert.deepEqual(lines.map((l) => l.t), [0, 2.01, 64]);
  const md = P.paragraphs(lines, [{ start_time: 0, title: "Intro" }, { start_time: 60, title: "Part two" }]);
  assert.equal(md, "## Intro\n\n[00:00] so today we build\n\n## Part two\n\n[01:04] it's & done.");
  assert.equal(P.clock(3725), "1:02:05");
});

test("folder names are safe on the NAS, and tags are validated no matter what the model sends", () => {
  assert.equal(P.folderName({ upload_date: "20260912", channel: "Two  Minute | Papers", title: 'What\'s new: GPT/Claude? <2026> "live"' }), "2026-09-12 Two Minute Papers — What's new GPT Claude 2026 live");
  assert.equal(P.folderName({ channel: "", title: "...hidden", id: "abc" }, "2026-01-02"), "2026-01-02 YouTube — hidden");
  assert.throws(() => P.validateTags("nope"), /object/);
  assert.throws(() => P.validateTags({ topics: "ai", confidence: 1 }), /topics list/);
  assert.throws(() => P.validateTags({ topics: [], confidence: 1 }), /no topics/);
  assert.throws(() => P.validateTags({ topics: ["ai"] }), /confidence/);
  const t = P.validateTags({ topics: ["#AI Agents", "ai agents", 3, "x".repeat(99)], format: "podcast", tone: " Dry ", why_useful: "fits\nthe channel", confidence: "1.4" });
  assert.deepEqual(t, { topics: ["ai agents", "x".repeat(40)], format: "other", tone: "dry", why_useful: "fits the channel", confidence: 1 });
  assert.deepEqual(P.pickCaptions({ subtitles: { "en-US": [{ ext: "vtt" }], en: [{ ext: "vtt" }] } }), { lang: "en", auto: false });
  assert.deepEqual(P.pickCaptions({ language: "en", automatic_captions: { "en-orig": [{ ext: "vtt" }], en: [{ ext: "vtt" }] } }), { lang: "en-orig", auto: true });
  assert.equal(P.pickCaptions({ language: "es", automatic_captions: { "es-orig": [{ ext: "vtt" }], en: [{ ext: "vtt" }] } }), null, "a machine translation isn't the video's own captions");
  assert.deepEqual(P.parseProgress("[bwos] downloading 500 1000 NA 2048.5 3 137"), { kind: "download", status: "downloading", done: 500, total: 1000, speed: 2048.5, eta: 3, format: "137" });
  assert.deepEqual(P.parseProgress("[bwos] downloading 500 NA 1200 NA NA NA"), { kind: "download", status: "downloading", done: 500, total: 1200, speed: null, eta: null, format: null });
  assert.match(P.explainError("WARNING: x\nERROR: [youtube] abc: Sign in to confirm you’re not a bot."), /sign-in/);
  assert.match(P.explainError("ERROR: [youtube] aaaaaaaaaaa: This video is unavailable"), /unavailable \(removed/, "yt-dlp 2026.08.19's wording");
});

// ── The server ─────────────────────────────────────────
test("status says yt-dlp is there, which version, the JS runtime and the caps; the routes are Bruce's only", async () => {
  const s = (await api.get("/os/api/youtube/status")).data;
  assert.equal(s.ytdlp.installed, true);
  assert.equal(s.ytdlp.version, "2026.08.19");
  assert.match(s.jsRuntime, /^Node v\d+/);
  assert.deepEqual(s.caps, { minutes: 10, gb: 0.05, height: 1080 });
  assert.equal(s.saveTo, "YouTube");
  assert.deepEqual(s.defaultHelper, { via: "claude", model: "haiku" });
  const anon = await fetch(`${box.base}/os/api/youtube/jobs`);
  assert.equal(anon.status, 403);
  const agent = await fetch(`${box.base}/os/api/youtube/jobs`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(agent.status, 403, "agent keys only open /os/api/agent/*");
  const cross = await fetch(`${box.base}/os/api/youtube/jobs`, { method: "POST", headers: { cookie: `bwos=${TOKEN}`, origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ url: "https://youtu.be/tinyVideo01" }) });
  assert.equal(cross.status, 403);
});

test("bad links and bad folders are refused with a reason, and nothing reaches yt-dlp", async () => {
  for (const url of ["https://vimeo.com/1", "--exec touch /tmp/bwos-pwned", "https://www.youtube.com/playlist?list=PLx", "https://www.youtube.com/@someone"]) {
    const r = await api.post("/os/api/youtube/jobs", { url });
    assert.equal(r.status, 400, url);
  }
  for (const saveTo of ["@codex", "../outside", "YouTube/../../etc", ".archive", "Inbox/.hidden"]) {
    const r = await api.post("/os/api/youtube/jobs", { url: "https://youtu.be/tinyVideo01", saveTo });
    assert.equal(r.status, 400, saveTo);
    assert.match(r.data.error, /Library folder/);
  }
  assert.equal(existsSync(files.log), false, "yt-dlp was never run for any of them");
});

test("a video with captions lands as one Library folder: MP4, thumbnail, trimmed info.json, captions and transcript, then tags", async () => {
  const j0 = await go("tinyVideo01", { url: "https://youtu.be/tinyVideo01?si=tracking&t=12" });
  assert.equal(j0.url, "https://www.youtube.com/watch?v=tinyVideo01");
  assert.equal(j0.saveTo, "YouTube");
  const j = await settled(j0.id);
  assert.equal(j.state, "done", j.error);
  assert.equal(j.folder, "YouTube/2026-09-12 Test Channel — A Tiny Test Video");
  const dir = join(box.library, j.folder);
  assert.deepEqual(readdirSync(dir).sort(), ["captions.en.vtt", "info.json", "thumbnail.jpg", "transcript.md", "video.mp4"]);
  assert.deepEqual(readdirSync(join(box.library, "YouTube")).filter((n) => n.startsWith(".")), [], "no staging folder left behind");
  assert.deepEqual(j.files, { video: `${j.folder}/video.mp4`, info: `${j.folder}/info.json`, thumbnail: `${j.folder}/thumbnail.jpg`, captions: `${j.folder}/captions.en.vtt`, transcript: `${j.folder}/transcript.md` });
  assert.equal(readFileSync(join(dir, "thumbnail.jpg")).subarray(0, 3).toString("hex"), "ffd8ff", "the WebP thumbnail became a JPG");

  const info = JSON.parse(readFileSync(join(dir, "info.json"), "utf8"));
  assert.equal(info.title, "A Tiny Test Video");
  assert.equal(info.channel, "Test Channel");
  assert.equal(info.channel_url, "https://www.youtube.com/@testchannel");
  assert.equal(info.webpage_url, "https://www.youtube.com/watch?v=tinyVideo01");
  assert.equal(info.upload_date, "2026-09-12");
  assert.equal(info.duration, 42);
  assert.equal(info.chapters.length, 2);
  assert.equal(info.view_count, 1234);
  assert.equal(info.language, "en");
  assert.equal(info.formats, undefined, "yt-dlp's format list isn't kept");
  assert.equal(info._secret_field_that_should_not_be_kept, undefined);
  assert.equal(info.bwos.transcript.source, "captions");
  assert.deepEqual(info.bwos.tags.topics, ["ai agents", "home lab"]);
  assert.match(info.bwos.note, /credit the channel/);

  const md = readFileSync(join(dir, "transcript.md"), "utf8");
  assert.match(md, /^# A Tiny Test Video\n\n\*\*Test Channel\*\* · \[watch on YouTube\]\(https:\/\/www\.youtube\.com\/watch\?v=tinyVideo01\) · 00:42 · uploaded 2026-09-12\n/);
  assert.match(md, /the video's own English captions \(en\)/);
  assert.match(md, /## Intro\n\n\[00:00\] Today we wire an agent into the home lab\.\n\n## The build\n\n\[00:05\] It's simpler than you'd think\./);

  assert.equal(j.transcript.state, "done");
  assert.equal(j.transcript.source, "captions");
  assert.equal(j.tags.state, "done", j.tags.error);
  assert.deepEqual(j.tags.value, { topics: ["ai agents", "home lab"], format: "tutorial", tone: "practical", why_useful: "A hands-on agent build Bruce can react to and redo for small businesses.", confidence: 0.82 });
  assert.equal(j.tags.by, "claude (claude-haiku-4-5)"); // the default "haiku" recorded as its version
  assert.equal(j.tags.schema, P.TAG_SCHEMA);
  const h = helperCalls().at(-1);
  assert.equal(h.claude, true);
  assert.deepEqual(h.argv.slice(h.argv.indexOf("--model"), h.argv.indexOf("--model") + 2), ["--model", "claude-haiku-4-5"], "cheap by default");
  assert.equal(h.argv[h.argv.indexOf("--tools") + 1], "", "the tagger gets no tools");
  assert.match(h.input, /"title": "A Tiny Test Video"/);
  assert.match(h.input, /Today we wire an agent/, "the transcript excerpt goes in");

  // the Library shows the video with its own thumbnail and details
  const lib = (await api.get(`/os/api/library/list?folder=${encodeURIComponent("YouTube")}&recursive=1`)).data;
  const v = lib.find((a: any) => a.path === j.files.video);
  assert.equal(v.type, "video");
  assert.equal(v.meta.poster, j.files.thumbnail);
  assert.equal(v.meta.source, "https://www.youtube.com/watch?v=tinyVideo01");
  assert.equal(v.meta.youtube.role, "video");
  assert.equal(v.meta.youtube.channel, "Test Channel");
  assert.equal(v.meta.youtube.duration, 42);
  assert.equal(v.meta.youtube.transcript, j.files.transcript);
  assert.deepEqual(v.meta.youtube.tags.topics, ["ai agents", "home lab"]);
  assert.equal(lib.find((a: any) => a.path === j.files.transcript).meta.youtube.role, "transcript");
  const t = await fetch(`${box.base}/os/api/library/thumb?path=${encodeURIComponent(j.files.video)}&w=120`, { headers: { cookie: `bwos=${TOKEN}` } });
  assert.equal(t.status, 200);
  assert.equal(t.headers.get("content-type"), "image/webp");
  const f = await fetch(`${box.base}/os/api/library/file?path=${encodeURIComponent(j.files.video)}`, { headers: { cookie: `bwos=${TOKEN}`, range: "bytes=0-99" } });
  assert.equal(f.status, 206, "the lightbox can stream it");
  assert.equal(f.headers.get("content-type"), "video/mp4");
});

test("yt-dlp is run with argv only: no config, no cookies, H.264/AAC ≤1080p into MP4, capped, our progress format, and the URL after --", async () => {
  const [probe] = argvFor("tinyVideo01", "probe"), [dl] = argvFor("tinyVideo01", "download"), [cap] = argvFor("tinyVideo01", "captions");
  for (const a of [probe, dl, cap]) {
    assert.deepEqual(a.slice(-2), ["--", "https://www.youtube.com/watch?v=tinyVideo01"]);
    for (const flag of ["--ignore-config", "--no-cookies", "--no-playlist"]) assert.ok(a.includes(flag), `${flag} in ${a.join(" ")}`);
    const js = a.indexOf("--js-runtimes");
    assert.equal(a[js - 1], "--no-js-runtimes");
    assert.equal(a[js + 1], `node:${process.execPath}`);
    assert.ok(!a.some((x) => /cookies-from-browser|^--cookies$|--exec|--netrc/.test(x)));
  }
  const val = (a: string[], k: string) => a[a.indexOf(k) + 1];
  assert.equal(val(probe, "-f"), "bv*+ba/b");
  assert.equal(val(probe, "-S"), "vcodec:h264,lang,quality,res:1080,fps,hdr:12,acodec:aac");
  assert.equal(val(dl, "--merge-output-format"), "mp4");
  assert.equal(val(dl, "--remux-video"), "mp4");
  assert.equal(val(dl, "--max-filesize"), "51M");
  assert.equal(val(dl, "--match-filters"), "!is_live & duration <= 600");
  assert.equal(val(dl, "--progress-template"), P.PROGRESS_TEMPLATE);
  assert.ok(dl.includes("--write-thumbnail") && dl.includes("--no-write-subs") && dl.includes("--newline"));
  assert.match(val(dl, "-P"), /\/library\/YouTube\/\.yt-[0-9a-f]+$/, "downloads into a hidden staging folder in the destination");
  assert.equal(val(cap, "--sub-langs"), "en");
  assert.ok(cap.includes("--write-subs") && cap.includes("--skip-download"));
});

test("the same video again returns the saved one; asked to download again, it gets a new folder and nothing is overwritten", async () => {
  const again = await go("tinyVideo01");
  assert.equal(again.existing, true);
  assert.equal(again.folder, "YouTube/2026-09-12 Test Channel — A Tiny Test Video");
  const j = await settled((await go("tinyVideo01", { again: true })).id);
  assert.equal(j.state, "done", j.error);
  assert.equal(j.folder, "YouTube/2026-09-12 Test Channel — A Tiny Test Video (2)");
  assert.ok(existsSync(join(box.library, "YouTube/2026-09-12 Test Channel — A Tiny Test Video/video.mp4")));
  const odd = await settled((await go("slashTitle1")).id);
  assert.equal(odd.folder, "YouTube/2025-01-01 Two Minute Papers — What's new GPT Claude 2026 live");
});

test("auto-captions: the rolling duplicates collapse into one clean transcript", async () => {
  const j = await settled((await go("autoCapt002")).id);
  assert.equal(j.transcript.state, "done", j.transcript.error);
  assert.equal(j.transcript.source, "auto-captions");
  assert.equal(j.files.captions, `${j.folder}/captions.en-orig.vtt`);
  const [cap] = argvFor("autoCapt002", "captions");
  assert.ok(cap.includes("--write-auto-subs"));
  assert.equal(cap[cap.indexOf("--sub-langs") + 1], "en-orig");
  const md = readFileSync(join(box.library, j.files.transcript), "utf8");
  assert.match(md, /YouTube's English auto-captions \(en-orig\)/);
  assert.match(md, /## Intro\n\n\[00:00\] so today we wire an agent\n\n## The build\n\n\[00:04\] into the home lab & it works\./);
  assert.equal(md.match(/so today we/g)?.length, 1);
});

test("no English captions: Whisper transcribes the audio track", async () => {
  const before = W.calls;
  const j = await settled((await go("noCaptions3")).id);
  assert.equal(j.state, "done", j.error);
  assert.equal(j.transcript.state, "done", j.transcript.error);
  assert.equal(j.transcript.source, "whisper");
  assert.equal(j.transcript.model, "large-v3 on cuda");
  assert.equal(W.calls, before + 1);
  assert.equal(W.lastFilename, hasFfmpeg ? "audio.m4a" : "video.mp4", "only the sound is sent when ffmpeg is here");
  assert.equal(argvFor("noCaptions3", "captions").length, 0, "no caption download was tried");
  assert.equal(j.files.captions, undefined);
  const md = readFileSync(join(box.library, j.files.transcript), "utf8");
  assert.match(md, /Whisper \(large-v3 on cuda\)/);
  assert.match(md, /## Intro\n\n\[00:00\] Hallo zusammen\. Heute bauen wir einen Agenten\./);
  assert.deepEqual(readdirSync(join(box.dir, "data", "youtube")).filter((n) => n !== "jobs.json" && !n.endsWith(".tmp")), [], "scratch audio is cleaned up");
});

test("captions that fail to download fall back to Whisper, and say so", async () => {
  const j = await settled((await go("capFail0004")).id);
  assert.equal(j.transcript.source, "whisper");
  assert.match(j.transcript.note, /captions didn't download \(YouTube is rate-limiting/);
  assert.equal(j.files.captions, undefined);
});

test("Helios down: the video is kept, the transcript fails with a reason, and Retry picks it up", async () => {
  W.mode = "down";
  const j = await settled((await go("whisperDn13")).id);
  assert.equal(j.state, "done");
  assert.equal(j.transcript.state, "failed");
  assert.match(j.transcript.error, /Whisper isn't answering .* retry when it's back/);
  assert.equal(j.tags.state, "done", "tags still run on the title and description");
  assert.ok(existsSync(join(box.library, j.files.video)));
  W.mode = "fail";
  let r = await api.post(`/os/api/youtube/jobs/${j.id}/retry`, { step: "transcript" });
  assert.equal(r.status, 200);
  let k = await until(() => job(j.id), (x) => x.transcript.state === "failed" && x.transcript.at !== j.transcript.at);
  assert.match(k.transcript.error, /Whisper failed: CUDA out of memory/);
  W.mode = "ok";
  r = await api.post(`/os/api/youtube/jobs/${j.id}/retry`, { step: "transcript" });
  k = await until(() => job(j.id), (x) => x.transcript.state === "done");
  assert.equal(k.transcript.source, "whisper");
  assert.ok(existsSync(join(box.library, k.files.transcript)));
  assert.equal((await api.post(`/os/api/youtube/jobs/${j.id}/retry`, { step: "transcript" })).status, 400, "a finished transcript isn't redone");
});

test("caps: too long, too big, live, and a download that outgrows the size cap are all stopped, leaving nothing behind", async () => {
  const long = await settled((await go("tooLong0005")).id);
  assert.equal(long.state, "failed");
  assert.match(long.error, /1:00:00 long — the cap is 10 minutes/);
  const big = await settled((await go("tooBig00006")).id);
  assert.match(big.error, /about 200 MB — the cap is 51 MB/);
  const liveJ = await settled((await go("liveNow0007")).id);
  assert.match(liveJ.error, /live stream/);
  for (const id of ["tooLong0005", "tooBig00006", "liveNow0007"]) assert.equal(argvFor(id, "download").length, 0, `${id} never started downloading`);
  const over = await settled((await go("overCap0012")).id);
  assert.equal(over.state, "failed");
  assert.match(over.error, /passed the 51 MB cap/);
  assert.equal(over.folder, null);
  assert.deepEqual(readdirSync(join(box.library, "YouTube")).filter((n) => n.startsWith(".yt-")), []);
  const bot = await settled((await go("botCheck008")).id);
  assert.match(bot.error, /sign-in to prove this isn't a bot/);
});

test("one download at a time: the next waits in the queue, Cancel kills the running one and cleans up, the queue moves on", async () => {
  const slow = await go("slowDown009");
  const next = await go("queued00010");
  const waiting = await go("afterRst016");
  const s = await until(() => job(slow.id), (j) => j.state === "downloading" && j.progress > 0.05);
  assert.ok(s.progress < 1);
  assert.match(s.stage, /^Downloading video \(1 of 2\)$/);
  assert.ok(s.bytes > 0 && s.speed === 1048576);
  assert.equal((await job(next.id)).state, "queued");
  assert.equal((await job(waiting.id)).state, "queued");
  const c = await api.post(`/os/api/youtube/jobs/${waiting.id}/cancel`);
  assert.equal(c.data.state, "canceled", "a queued download is just dropped");
  const pid = calls().find((x) => x.argv && x.argv.at(-1)?.endsWith("slowDown009") && !x.argv.includes("-J"))!.pid;
  await api.post(`/os/api/youtube/jobs/${slow.id}/cancel`);
  const gone = await settled(slow.id);
  assert.equal(gone.state, "canceled");
  await until(async () => dead(pid), (x) => x, 8000);
  // (it says canceled a moment before its folder is gone)
  await until(async () => readdirSync(join(box.library, "YouTube")).filter((n) => n.startsWith(".yt-") && n !== `.yt-${next.id}`), (left) => left.length === 0, 8000);
  const n = await settled(next.id);
  assert.equal(n.state, "done", n.error);
  assert.equal(argvFor("afterRst016", "probe").length, 0, "the canceled one never ran");
  // downloads never overlapped
  const runs = new Map<number, { a: number; b: number }>();
  for (const x of calls()) {
    if (x.argv && !x.argv.includes("-J") && !x.argv.includes("--skip-download")) runs.set(x.pid, { a: x.at, b: Infinity });
    if (x.end && runs.has(x.pid)) runs.get(x.pid)!.b = x.at;
  }
  const spans = [...runs.values()].sort((p, q) => p.a - q.a);
  assert.ok(spans.length >= 8);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i].a >= spans[i - 1].b, "no two downloads at once");
});

test("a video that isn't H.264 is converted, so it plays in Chrome, Remotion and HyperFrames", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const j = await settled((await go("mpeg4Vid011")).id);
  assert.equal(j.state, "done", j.error);
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", join(box.library, j.files.video)], { encoding: "utf8" });
  assert.deepEqual(probe.stdout.trim().split("\n").sort(), ["aac", "h264"]);
});

test("tags: messy answers are cleaned, junk is refused with a reason, Retry re-tags; Codex runs at low effort", async () => {
  writeFileSync(files.helperMode, "messy");
  const m = await settled((await go("tagsMessy14")).id);
  assert.equal(m.tags.state, "done", m.tags.error);
  assert.deepEqual(m.tags.value.topics, ["ai agents", "home lab", "a", "b", "c", "d", "e", "f"]);
  assert.equal(m.tags.value.format, "other");
  assert.equal(m.tags.value.tone, "upbeat");
  assert.equal(m.tags.value.confidence, 1);
  assert.equal(m.tags.value.why_useful.length, 220);
  writeFileSync(files.helperMode, "junk");
  await api.post(`/os/api/youtube/jobs/${m.id}/retry`, { step: "tags" });
  let t = await until(() => job(m.id), (x) => x.tags.state === "failed");
  assert.match(t.tags.error, /didn't return JSON/);
  assert.equal(t.tags.value.format, "other", "the last good tags are kept");
  writeFileSync(files.helperMode, "badshape");
  await api.post(`/os/api/youtube/jobs/${m.id}/retry`, { step: "tags" });
  t = await until(() => job(m.id), (x) => x.tags.state === "failed" && /topics list/.test(x.tags.error ?? ""));
  writeFileSync(files.helperMode, "good");
  await api.post(`/os/api/youtube/jobs/${m.id}/retry`, { step: "tags" });
  t = await until(() => job(m.id), (x) => x.tags.state === "done");
  assert.equal(t.tags.value.format, "tutorial");
  assert.equal(JSON.parse(readFileSync(join(box.library, t.files.info), "utf8")).bwos.tags.format, "tutorial");

  const c = await settled((await go("viaCodex017", { via: "codex", model: "gpt-test-small" })).id);
  assert.equal(c.tags.state, "done", c.tags.error);
  assert.equal(c.tags.by, "codex (gpt-test-small)");
  const h = helperCalls().at(-1);
  assert.equal(h.claude, false);
  assert.ok(h.argv.includes('model_reasoning_effort="low"'));
  assert.deepEqual(h.argv.slice(h.argv.indexOf("-m"), h.argv.indexOf("-m") + 2), ["-m", "gpt-test-small"]);
});

test("saveTo: any plain Library folder (a project's Assets/YouTube) works", async () => {
  const j = await settled((await go("projectDl18", { saveTo: "OP-02 Command Center/Assets/YouTube/" })).id);
  assert.equal(j.state, "done", j.error);
  assert.equal(j.saveTo, "OP-02 Command Center/Assets/YouTube");
  assert.equal(j.folder, "OP-02 Command Center/Assets/YouTube/2026-09-12 Test Channel — A Tiny Test Video");
  assert.ok(existsSync(join(box.library, j.files.video)));
});

test("a restart: the download it cut off is marked failed and cleaned up, the queued one carries on", async () => {
  const r = await go("restartMe15");
  const q = await go("afterRst016", { again: true });
  await until(() => job(r.id), (j) => j.state === "downloading");
  await stop(srv);
  srv = await start(box, env);
  const a = await job(r.id);
  assert.equal(a.state, "failed");
  assert.match(a.error, /interrupted by a restart/);
  assert.equal(existsSync(join(box.library, "YouTube", `.yt-${r.id}`)), false, "its half-done staging folder is removed");
  const b = await settled(q.id);
  assert.equal(b.state, "done", b.error);
  const list = (await api.get("/os/api/youtube/jobs")).data;
  assert.ok(list.length >= 15 && list[0].createdAt >= list.at(-1).createdAt, "newest first");
});

test("the Library offline (NAS not mounted) or yt-dlp missing: a clear 503, nothing written", async () => {
  const b2 = await sandbox();
  const cfg = JSON.parse(readFileSync(join(b2.dir, "config.json"), "utf8"));
  cfg.library.root = join(b2.dir, "not-mounted", "Library");
  writeFileSync(join(b2.dir, "config.json"), JSON.stringify(cfg));
  const s2 = await start(b2, env);
  try {
    const r = await client(b2).post("/os/api/youtube/jobs", { url: "https://youtu.be/tinyVideo01" });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /Library is offline/);
    assert.equal(existsSync(join(b2.dir, "not-mounted")), false, "never recreated on local disk");
  } finally { await stop(s2); }
  const b3 = await sandbox();
  const s3 = await start(b3, { ...env, BWOS_YTDLP: join(b3.dir, "no-such-yt-dlp") });
  try {
    const st = (await client(b3).get("/os/api/youtube/status")).data;
    assert.equal(st.ytdlp.installed, false);
    assert.match(st.ytdlp.error, /isn't installed/);
    const r = await client(b3).post("/os/api/youtube/jobs", { url: "https://youtu.be/tinyVideo01" });
    assert.equal(r.status, 503);
    assert.match(r.data.error, /yt-dlp isn't installed/);
  } finally { await stop(s3); }
});

test("an agent saves a video into the folder it picks, tagged; it follows only its own downloads; the owner's routes stay closed", async () => {
  const agent = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  const st = await agent("GET", "/os/api/agent/youtube/status");
  assert.equal(st.status, 200);
  assert.deepEqual([st.data.ytdlp.installed, st.data.saveTo], [true, "YouTube"]);
  assert.equal((await agent("POST", "/os/api/agent/youtube", { url: "https://example.com/not-youtube" })).status, 400);
  assert.equal((await agent("POST", "/os/api/agent/youtube", { url: "https://youtu.be/agentDl0019", folder: "../escape" })).status, 400);
  const r = await agent("POST", "/os/api/agent/youtube", { url: "https://youtu.be/agentDl0019", folder: "YouTube/Psych", tags: ["psych class", "memory"] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.saveTo, "YouTube/Psych");
  const j = await settled(r.data.id);
  assert.equal(j.state, "done", j.error);
  assert.equal(j.by, "mira");
  assert.ok(j.folder.startsWith("YouTube/Psych/"));
  const mine = await agent("GET", `/os/api/agent/youtube/${r.data.id}`);
  assert.deepEqual([mine.data.state, mine.data.files.video], ["done", `${j.folder}/video.mp4`]);
  // the video carries the tags, next to its YouTube details
  const listed = (await api.get(`/os/api/library/list?folder=${encodeURIComponent(j.folder)}`)).data.find((a: any) => a.name === "video.mp4");
  assert.deepEqual(listed.meta.tags, ["psych class", "memory"]);
  assert.equal(listed.meta.youtube.title, "A Tiny Test Video");
  // only its own downloads; and the owner's routes are still the owner's
  const all = await agent("GET", "/os/api/agent/youtube");
  assert.deepEqual(all.data.map((x: any) => x.id), [r.data.id]);
  const owners = (await api.get("/os/api/youtube/jobs")).data.find((x: any) => x.state === "done" && x.by === "bruce");
  if (owners) assert.equal((await agent("GET", `/os/api/agent/youtube/${owners.id}`)).status, 404);
  assert.equal((await fetch(`${box.base}/os/api/youtube/jobs`, { headers: { authorization: `Bearer ${AGENT_KEY}` } })).status, 403);
});

test("a failed download's half-done folder that a share wouldn't let go of is tidied at the next start; saved videos aren't touched", async () => {
  const failed = (await api.get("/os/api/youtube/jobs")).data.find((x: any) => x.state === "failed" && x.saveTo === "YouTube");
  assert.ok(failed, "an earlier test left a failed download");
  const left = join(box.library, "YouTube", `.yt-${failed.id}`);
  mkdirSync(left, { recursive: true });
  writeFileSync(join(left, "thumbnail.webp"), "x");
  const before = readdirSync(join(box.library, "YouTube")).filter((n) => !n.startsWith("."));
  await stop(srv);
  srv = await start(box, env);
  await until(async () => existsSync(left), (v) => v === false, 5000);
  assert.deepEqual(readdirSync(join(box.library, "YouTube")).filter((n) => !n.startsWith(".")), before, "every saved video is still there");
});

test("loading server/youtube.ts starts nothing: a download left queued by a restart is picked up only when startup calls recover()", async () => {
  const b = await sandbox();
  const marker = join(b.dir, "ytdlp-started"), bin = join(b.dir, "yt-dlp");
  writeFileSync(bin, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`);
  chmodSync(bin, 0o755);
  mkdirSync(join(b.dir, "data", "youtube"), { recursive: true });
  const sub = { state: "none", error: null, at: null };
  writeFileSync(join(b.dir, "data", "youtube", "jobs.json"), JSON.stringify([{
    id: "left0queued", url: "https://www.youtube.com/watch?v=leftQueued1", videoId: "leftQueued1", saveTo: "YouTube", via: "claude", model: "", by: "bruce",
    state: "queued", stage: null, progress: null, bytes: null, total: null, speed: null, eta: null, title: null, channel: null, channelUrl: null,
    duration: null, uploadDate: null, captions: null, folder: null, files: {}, transcript: { ...sub, source: null, model: null, note: null },
    tags: { ...sub, value: null, by: null, schema: "bwos.youtube-tags/1" }, error: null, createdAt: new Date().toISOString(), startedAt: null, endedAt: null,
  }]));
  const r = spawnSync(process.execPath, [join(FIX, "youtube-recover-probe.ts"), marker], {
    cwd: resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: b.dir, NODE_ENV: "test", BWOS_CONFIG: join(b.dir, "config.json"), BWOS_DATA: join(b.dir, "data"), BWOS_YTDLP: bin },
  });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout.trim().split("\n").at(-1)!);
  assert.equal(got.atImport, false, "nothing was started while the module loaded");
  assert.equal(got.afterRecover, true, "recover() carried the queued download on");
});

test("a download queue the restart can't pick up never stops the OS from listening: one plain line, the file left as it was, tried again next start", async () => {
  const sub = { state: "none", error: null, at: null };
  const job = { id: "cut0midway", url: "https://www.youtube.com/watch?v=cutMidway01", videoId: "cutMidway01", saveTo: "YouTube", via: "claude", model: "", by: "bruce",
    state: "probing", stage: null, progress: null, bytes: null, total: null, speed: null, eta: null, title: null, channel: null, channelUrl: null,
    duration: null, uploadDate: null, captions: null, folder: null, files: {}, transcript: { ...sub, source: null, model: null, note: null },
    tags: { ...sub, value: null, by: null, schema: "bwos.youtube-tags/1" }, error: null, createdAt: new Date().toISOString(), startedAt: null, endedAt: null };
  // a jobs file in a shape recover() can't read, and one it would rewrite in a folder it can't write to
  for (const [why, text, readOnly] of [["a corrupt queue", `{"not":"a list"}`, false], ["an unwritable queue", JSON.stringify([job]), true]] as const) {
    const b = await sandbox();
    const dir = join(b.dir, "data", "youtube"), file = join(dir, "jobs.json");
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, text);
    if (readOnly) chmodSync(dir, 0o555);
    let s: ChildProcess | undefined;
    try {
      s = await start(b, { BWOS_YTDLP: join(b.dir, "no-yt-dlp") });
      assert.equal((await client(b).get("/os/api/health")).status, 200, `${why}: the server answers`);
      assert.equal(readFileSync(file, "utf8"), text, `${why}: the file is as it was`);
      const line = logOf(s).split("\n").find((l) => l.startsWith("YouTube: the download queue couldn't be picked up"));
      assert.ok(line, `${why}: one line says so:\n${logOf(s)}`);
      assert.ok(!line.includes(b.dir) && !/\n\s+at /.test(logOf(s)), `${why}: no path, no stack`);
    } finally {
      if (s) await stop(s);
      if (readOnly) chmodSync(dir, 0o755);
    }
  }
});
