#!/usr/bin/env node
// Stands in for yt-dlp in tests. Logs every argv (and its pid, start/end) to FAKE_YTDLP_LOG, then acts on the video id
// after "--" as FAKE_YTDLP_SPEC ({ "<id>": { … } }) says: -J prints an info dict, a download prints progress in the
// OS's own --progress-template and writes video.mp4 + thumbnail.webp, --skip-download writes the caption file.
import { appendFileSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const argv = process.argv.slice(2);
const log = (o) => process.env.FAKE_YTDLP_LOG && appendFileSync(process.env.FAKE_YTDLP_LOG, JSON.stringify({ pid: process.pid, at: Date.now(), ...o }) + "\n");
if (argv.includes("--version")) { console.log("2026.08.19"); process.exit(0); }
log({ argv });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dash = argv.indexOf("--");
const url = dash >= 0 ? argv[dash + 1] : "";
// a search (Music, for a song with no link): FAKE_YTDLP_SPEC's "_search" maps the words to a video id, or a list of them
// (results in order); with --print, each is printed from its spec in that template (id, duration, channel, title)
if (url.startsWith("ytsearch")) {
  const words = url.replace(/^ytsearch\d*:/, "");
  const all = JSON.parse(readFileSync(process.env.FAKE_YTDLP_SPEC, "utf8"));
  const hits = [all._search?.[words] ?? []].flat();
  const tpl = argv[argv.indexOf("--print") + 1] ?? "%(id)s";
  for (const h of hits) {
    const sp = all[h] ?? {};
    console.log(tpl.replace("%(id)s", h).replace("%(duration)s", String(sp.duration ?? 42)).replace("%(channel)s", sp.channel ?? "Test Channel").replace("%(title)s", sp.title ?? "A Tiny Test Video"));
  }
  log({ end: true, code: 0 }); process.exit(0);
}
const id = new URL(url).searchParams.get("v");
const spec = (JSON.parse(readFileSync(process.env.FAKE_YTDLP_SPEC, "utf8"))[id]) ?? { missing: true };
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const paths = argv.flatMap((a, i) => (argv[i - 1] === "-P" ? [a] : []));
const home = paths.find((p) => !p.startsWith("temp:"));
const done = (code) => { log({ end: true, code }); process.exit(code); };
process.on("SIGTERM", () => done(143));

if (spec.missing) { console.error(`ERROR: [youtube] ${id}: Video unavailable. This video is not available`); done(1); }
if (spec.fail && argv.includes("-J")) { console.error(spec.fail === "bot" ? `ERROR: [youtube] ${id}: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.` : `ERROR: [youtube] ${id}: ${spec.fail}`); done(1); }

const info = {
  id, title: spec.title ?? "A Tiny Test Video", channel: spec.channel ?? "Test Channel", channel_id: "UCtest", channel_url: "https://www.youtube.com/@testchannel",
  uploader: spec.channel ?? "Test Channel", webpage_url: url, upload_date: spec.upload_date ?? "20260912", duration: spec.duration ?? 42,
  description: spec.description ?? "How I wired an AI agent into my home lab.\nLinks below.", tags: ["ai", "homelab"], categories: ["Science & Technology"],
  view_count: 1234, like_count: 56, comment_count: 7, language: spec.language ?? "en", live_status: spec.live ? "is_live" : "not_live", availability: "public",
  chapters: spec.chapters ?? [{ start_time: 0, end_time: 3, title: "Intro" }, { start_time: 3, end_time: 42, title: "The build" }],
  width: 1920, height: 1080, fps: 30, extractor_key: "Youtube",
  formats: [{ format_id: "137", url: "https://example.invalid/v" }, { format_id: "140", url: "https://example.invalid/a" }],
  requested_formats: [
    { format_id: "137", vcodec: "avc1.640028", acodec: "none", filesize: spec.size ?? 800_000 },
    { format_id: "140", vcodec: "none", acodec: "mp4a.40.2", filesize: spec.asize ?? 200_000 },
  ],
  subtitles: spec.captions === "manual" ? { en: [{ ext: "json3" }, { ext: "vtt" }], live_chat: [{ ext: "json" }] } : {},
  automatic_captions: spec.captions === "auto" ? { "en-orig": [{ ext: "vtt" }], en: [{ ext: "vtt" }], de: [{ ext: "vtt" }] } : spec.captions === "translated" ? { "es-orig": [{ ext: "vtt" }], en: [{ ext: "vtt" }] } : {},
  _secret_field_that_should_not_be_kept: "x".repeat(10),
  ...(spec.music ?? {}), // YouTube Music's own fields: track, artist, album, release_year
};

if (argv.includes("-J")) { await sleep(spec.probeMs ?? 0); console.log(JSON.stringify(info)); done(0); }

if (argv.includes("--skip-download")) {
  if (spec.captionsFail) { console.error(`ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests`); done(1); }
  const lang = opt("--sub-langs").replace(/\\/g, "");
  const vtt = spec.captions === "auto"
    ? "WEBVTT\nKind: captions\nLanguage: en\n\n00:00:00.000 --> 00:00:02.000 align:start position:0%\n\nso<00:00:00.500><c> today</c><00:00:01.000><c> we</c>\n\n00:00:02.000 --> 00:00:02.010 align:start position:0%\nso today we\n \n\n00:00:02.010 --> 00:00:04.000 align:start position:0%\nso today we\nwire<00:00:02.500><c> an</c><00:00:03.000><c> agent</c>\n\n00:00:04.000 --> 00:00:40.000 align:start position:0%\nwire an agent\ninto the home lab &amp; it works.\n"
    : "WEBVTT\n\n1\n00:00:00.000 --> 00:00:02.500\nToday we wire an agent\n\n2\n00:00:02.500 --> 00:00:05.000\n<i>into the home lab.</i>\n\n3\n00:00:05.000 --> 00:00:40.000\nIt&#39;s simpler than you&apos;d think.\n";
  writeFileSync(join(home, `captions.${lang}.vtt`), vtt);
  done(0);
}

// a download: progress for the video part, then the audio part, then the merge
const steps = spec.steps ?? 4, total = spec.size ?? 800_000;
for (const [fmt, size] of [["137", total], ["140", spec.asize ?? 200_000]]) {
  for (let i = 1; i <= steps; i++) {
    const got = spec.reportBytes ? spec.reportBytes * i : Math.round((size * i) / steps);
    console.log(`[bwos] ${i === steps ? "finished" : "downloading"} ${got} ${size} NA 1048576 ${steps - i} ${fmt}`);
    await sleep(spec.stepMs ?? 5);
  }
}
if (spec.fail) { console.error(`ERROR: ${spec.fail}`); done(1); }
console.log("[bwos-pp] started Merger");
const mp4 = spec.codec === "mpeg4" ? process.env.FAKE_YTDLP_MPEG4 : process.env.FAKE_YTDLP_MP4;
// Music asks for "audio.%(ext)s" and a "cover" thumbnail; the video downloads for "video" and "thumbnail"
const out = argv.includes("audio.%(ext)s") ? "audio.mp4" : "video.mp4", thumbName = argv.includes("thumbnail:cover.%(ext)s") ? "cover" : "thumbnail";
if (mp4 && existsSync(mp4)) copyFileSync(mp4, join(home, out));
else writeFileSync(join(home, out), Buffer.alloc(2048, 7));
if (process.env.FAKE_YTDLP_THUMB) copyFileSync(process.env.FAKE_YTDLP_THUMB, join(home, `${thumbName}.jpg`)); // a sandbox's nicer picture
else await sharp({ create: { width: 64, height: 36, channels: 3, background: "#c33" } }).webp().toFile(join(home, `${thumbName}.webp`));
console.log("[bwos-pp] finished MoveFiles");
done(0);
