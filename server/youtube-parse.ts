// The pure half of YouTube downloads (server/youtube.ts): which links are allowed, what a video folder is called,
// yt-dlp's progress lines, captions → a readable transcript, and the tag schema. No config, no I/O — tests import it.

// ── Links: one YouTube video, nothing else ─────────────
const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const ID = /^[A-Za-z0-9_-]{11}$/;

/** A pasted link → the video's id and its canonical watch URL (tracking, playlist and time params dropped), or why not. */
export function parseVideoUrl(raw: unknown): { id: string; url: string; short: boolean } | { error: string } {
  let s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { error: "paste a YouTube link" };
  if (s.length > 2000 || /\s/.test(s) || s.startsWith("-")) return { error: "that isn't a YouTube link" };
  if (!/^https?:\/\//i.test(s) && /^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { return { error: "that isn't a YouTube link" }; }
  const host = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol) || !HOSTS.has(host) || u.username || u.password || u.port) return { error: "only YouTube links (youtube.com, youtu.be) can be downloaded" };
  const path = u.pathname.replace(/\/+$/, "");
  let id: string | null = null, short = false;
  if (host.endsWith("youtu.be")) id = path.slice(1);
  else if (path === "/watch") id = u.searchParams.get("v");
  else {
    const m = path.match(/^\/(shorts|live|embed|v)\/([^/]+)$/);
    if (m) { id = m[2]; short = m[1] === "shorts"; }
  }
  if (!id) {
    if (path === "/playlist" || u.searchParams.has("list")) return { error: "that's a playlist — paste the link of one video in it" };
    if (/^\/(@|channel\/|c\/|user\/)/.test(path)) return { error: "that's a channel — paste the link of one of its videos" };
    return { error: "that YouTube link isn't a video" };
  }
  if (!ID.test(id)) return { error: "that YouTube link doesn't have a valid video id" };
  return { id, url: `https://www.youtube.com/watch?v=${id}`, short };
}

// ── Folder names: "<YYYY-MM-DD> <channel> — <title>" ───
const clean = (s: string, max: number) => {
  const t = String(s ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, " ").replace(/\s+/g, " ").trim();
  const cut = t.length > max ? t.slice(0, max).replace(/\s+\S*$/, "") || t.slice(0, max) : t;
  return cut.replace(/^[.\s]+|[.\s]+$/g, "");
};
/** upload_date "20260912" → "2026-09-12" (null when missing or malformed). */
export const isoDay = (d: unknown) => (typeof d === "string" && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null);
export function folderName(info: { upload_date?: unknown; channel?: unknown; uploader?: unknown; title?: unknown; id?: unknown }, today = new Date().toISOString().slice(0, 10)) {
  const day = isoDay(info.upload_date) ?? today;
  const channel = clean(String(info.channel ?? info.uploader ?? ""), 40) || "YouTube";
  const title = clean(String(info.title ?? ""), 90) || String(info.id ?? "video");
  return `${day} ${channel} — ${title}`;
}

// ── yt-dlp progress (our own --progress-template, so the format is ours, not yt-dlp's console output) ──
export const PROGRESS_TEMPLATE = "download:[bwos] %(progress.status)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s %(info.format_id)s";
export const POSTPROCESS_TEMPLATE = "postprocess:[bwos-pp] %(progress.status)s %(progress.postprocessor)s";
const num = (s: string | undefined) => { const n = Number(s); return s && s !== "NA" && Number.isFinite(n) ? n : null; };
export type Progress = { kind: "download"; status: string; done: number | null; total: number | null; speed: number | null; eta: number | null; format: string | null } | { kind: "post"; status: string; step: string };
export function parseProgress(line: string): Progress | null {
  let m = line.match(/\[bwos\] (\S+) (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)/);
  if (m) return { kind: "download", status: m[1], done: num(m[2]), total: num(m[3]) ?? num(m[4]), speed: num(m[5]), eta: num(m[6]), format: m[7] === "NA" ? null : m[7] };
  m = line.match(/\[bwos-pp\] (\S+) (\S+)/);
  if (m) return { kind: "post", status: m[1], step: m[2] };
  return null;
}
const PP: Record<string, string> = { Merger: "Merging into one MP4", FFmpegMerger: "Merging into one MP4", VideoRemuxer: "Making it an MP4", FFmpegVideoRemuxer: "Making it an MP4", MoveFiles: "Finishing up", MoveFilesAfterDownload: "Finishing up" };
export const stepLabel = (pp: string) => PP[pp] ?? PP[pp.replace(/PP$/, "")] ?? "Finishing up";

// ── yt-dlp errors, in words the owner can act on ───────────
export function explainError(text: string): string {
  const lines = String(text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = [...lines].reverse().find((l) => /^ERROR:/.test(l))?.replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]*:?\s*)?/, "") ?? lines.at(-1) ?? "";
  const all = lines.join("\n");
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(all)) return "YouTube asked for a sign-in to prove this isn't a bot. The OS downloads without any account or cookies, so it can't get this one right now — try again later.";
  if (/confirm your age|age.?restricted|inappropriate for some users/i.test(all)) return "This video is age-restricted, and the OS downloads without signing in, so it can't get it.";
  if (/Private video/i.test(all)) return "That video is private.";
  if (/members.?only|Join this channel/i.test(all)) return "That video is for channel members only.";
  if (/Video unavailable|video is unavailable|This video is not available|has been removed/i.test(all)) return "YouTube says that video is unavailable (removed, blocked here, or the link is wrong).";
  if (/HTTP Error 429|Too Many Requests/i.test(all)) return "YouTube is rate-limiting this machine (HTTP 429). Give it a while and try again.";
  if (/JavaScript runtime|js.?runtime|n challenge|signature solving|challenge solv/i.test(all)) return `yt-dlp couldn't solve YouTube's player challenge (${err.slice(0, 160)}). Update it (yt-dlp -U) and check Node 22+ is available.`;
  if (/larger than max-filesize|File is larger than/i.test(all)) return "The file is bigger than the size cap, so the download stopped.";
  if (/does not pass filter/i.test(all)) return "It's live or longer than the length cap, so it wasn't downloaded.";
  if (/ffmpeg.*not (found|installed)|ffprobe.*not found/i.test(all)) return "ffmpeg isn't installed on this machine, and it's needed to merge the video and audio.";
  return (err || "yt-dlp stopped without saying why").slice(0, 600);
}

// ── Captions (WebVTT) → a clean, timestamped transcript ─
// YouTube's auto-captions roll: every cue repeats the line before it, carries <00:00:01.234><c> word timings, and a
// 10 ms cue re-shows the finished line. Keep each spoken line once, in order.
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decode = (s: string) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (all, e: string) => ENT[e.toLowerCase()] ?? (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : all));
const secs = (t: string) => { const p = t.split(":").map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
export type Line = { t: number; text: string };
export function vttLines(vtt: string): Line[] {
  const out: Line[] = [];
  const recent: string[] = [];
  const rows = String(vtt).replace(/\r/g, "").split("\n");
  let t: number | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.includes("-->")) { t = secs(row.split("-->")[0].trim()); continue; }
    if (t === null || rows[i + 1]?.includes("-->")) continue; // the header, or a cue's id line
    const text = decode(row.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
    if (!text || recent.includes(text)) continue;
    out.push({ t, text });
    recent.push(text);
    if (recent.length > 3) recent.shift();
  }
  return out;
}

export const clock = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`;
};

/** Timed lines → paragraphs of about half a minute, each starting "[mm:ss]", with the video's chapters as headings. */
export function paragraphs(lines: Line[], chapters: { start_time: number; title: string }[] = []) {
  const chs = [...chapters].filter((c) => Number.isFinite(c.start_time) && c.title).sort((a, b) => a.start_time - b.start_time);
  let ci = 0, start = -1, buf: string[] = [];
  const out: string[] = [];
  const flush = () => { if (buf.length) out.push(`[${clock(start)}] ${buf.join(" ")}`); buf = []; start = -1; };
  for (const l of lines) {
    while (ci < chs.length && chs[ci].start_time <= l.t) { flush(); out.push(`## ${chs[ci].title.trim()}`); ci++; }
    if (start < 0) start = l.t;
    buf.push(l.text);
    if ((l.t - start >= 30 && /[.!?…]["')\]]?$/.test(l.text)) || l.t - start >= 45) flush();
  }
  flush();
  return out.join("\n\n");
}

/** Whisper's answer → the same paragraphs when it sent segments, else its text split on sentences. */
export function whisperLines(d: { text: string; segments?: unknown }): Line[] | null {
  if (!Array.isArray(d.segments)) return null;
  const out = (d.segments as any[]).filter((s) => typeof s?.text === "string" && s.text.trim() && Number.isFinite(Number(s.start))).map((s) => ({ t: Number(s.start), text: String(s.text).trim() }));
  return out.length ? out : null;
}
export const plainParagraphs = (text: string) => {
  const sentences = String(text).replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  for (let i = 0; i < sentences.length; i += 5) out.push(sentences.slice(i, i + 5).join(" "));
  return out.join("\n\n");
};

// ── Tags: typed labels + a confidence, the shape a Jev-style classifier returns ─────────────────────────────
// Today a helper model (Claude / Codex) fills it with structured output; a local classifier on Helios can replace that
// later as long as it returns this same object (TAG_SCHEMA is the version stamped on every result).
export const TAG_SCHEMA = "bwos.youtube-tags/1";
export const FORMATS = ["tutorial", "review", "commentary", "news", "interview", "vlog", "short", "other"] as const;
export type Tags = { topics: string[]; format: (typeof FORMATS)[number]; tone: string; why_useful: string; confidence: number };
const line = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
/** Whatever the model sent → valid tags, or a throw saying what was wrong. Never trusts the model's types. */
export function validateTags(j: unknown): Tags {
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("the tagger didn't return an object");
  const o = j as Record<string, unknown>;
  if (!Array.isArray(o.topics)) throw new Error("the tagger's answer has no topics list");
  const topics = [...new Set(o.topics.filter((t) => typeof t === "string").map((t) => line(t, 40).toLowerCase().replace(/^#/, "")).filter(Boolean))].slice(0, 8);
  if (!topics.length) throw new Error("the tagger returned no topics");
  const format = (FORMATS as readonly string[]).includes(String(o.format)) ? (o.format as Tags["format"]) : "other";
  const c = typeof o.confidence === "number" ? o.confidence : typeof o.confidence === "string" && o.confidence.trim() ? Number(o.confidence) : NaN;
  if (!Number.isFinite(c)) throw new Error("the tagger's answer has no confidence number");
  return { topics, format, tone: line(o.tone, 40).toLowerCase(), why_useful: line(o.why_useful, 220), confidence: Math.round(Math.min(1, Math.max(0, c)) * 100) / 100 };
}

// ── info.json: the fields worth keeping from yt-dlp's (huge) info dict ──
export function trimInfo(i: any) {
  const pick = (k: string) => (i?.[k] === undefined ? null : i[k]);
  return {
    id: pick("id"), title: pick("title"), channel: i?.channel ?? i?.uploader ?? null, channel_id: pick("channel_id"), channel_url: i?.channel_url ?? i?.uploader_url ?? null,
    webpage_url: i?.id ? `https://www.youtube.com/watch?v=${i.id}` : pick("webpage_url"), upload_date: isoDay(i?.upload_date), duration: pick("duration"),
    description: typeof i?.description === "string" ? i.description.slice(0, 20_000) : null,
    chapters: Array.isArray(i?.chapters) ? i.chapters.map((c: any) => ({ start_time: c.start_time, end_time: c.end_time, title: c.title })) : [],
    tags: Array.isArray(i?.tags) ? i.tags.slice(0, 60) : [], categories: Array.isArray(i?.categories) ? i.categories : [],
    view_count: pick("view_count"), like_count: pick("like_count"), comment_count: pick("comment_count"), language: pick("language"),
    live_status: pick("live_status"), availability: pick("availability"), width: pick("width"), height: pick("height"), fps: pick("fps"),
  };
}

/** The caption track to use: the video's own English subtitles, else English auto-captions of an English video. */
export function pickCaptions(i: any): { lang: string; auto: boolean } | null {
  const en = (keys: string[]) => keys.filter((k) => /^en(-|$)/i.test(k) && k !== "live_chat").sort((a, b) => (a === "en" ? -1 : b === "en" ? 1 : a.localeCompare(b)))[0];
  const hasVtt = (tracks: any) => Array.isArray(tracks) && tracks.some((t) => t?.ext === "vtt" || !t?.ext);
  const subs = i?.subtitles && typeof i.subtitles === "object" ? Object.keys(i.subtitles).filter((k) => hasVtt(i.subtitles[k])) : [];
  const manual = en(subs);
  if (manual) return { lang: manual, auto: false };
  const auto = i?.automatic_captions && typeof i.automatic_captions === "object" ? Object.keys(i.automatic_captions).filter((k) => hasVtt(i.automatic_captions[k])) : [];
  if (auto.includes("en-orig")) return { lang: "en-orig", auto: true };
  const lang = String(i?.language ?? "");
  if (/^en/i.test(lang) || (!lang && auto.includes("en") && !auto.some((k) => /-orig$/.test(k)))) {
    const k = en(auto);
    if (k) return { lang: k, auto: true };
  }
  return null;
}
