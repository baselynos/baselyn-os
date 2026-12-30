// What a share-page preview job may decode, and how (server/share-previews.ts starts the job, server/share-preview-job.ts
// is the job). Shared by both, so the rules the job follows are the rules the tests read. Nothing here has a side
// effect or touches the OS: the job loads this and sharp, never the OS's config, secrets or data.
//
// The rules (Astra and Sol, share page review round 1, 2026-12-09):
//   - only the formats the page shows, named from the file's extension and checked against the file's own first bytes
//     before anything decodes it: a ".mp4" that is really a playlist or a concat list (text that names other files) is
//     refused, never handed to a decoder that might follow it
//   - ffmpeg is told the container (-f, never guessed), reads through the `file` protocol only, never follows a QuickTime
//     reference to another file (-enable_drefs 0), and decodes one video stream with one thread
//   - at most MOST_PIXELS decoded, at most a fixed number of bytes read, one picture out
import { extname } from "node:path";

export const PREVIEW_WIDTH = 800;
/** The most pixels a job decodes (a picture, or one frame of a video). */
export const MOST_PIXELS = 40_000_000;
/** The most bytes a job reads of a picture (it reads the whole file), and of a video (ffmpeg reads what one frame needs). */
export const IMAGE_READ_MAX = 60 * 1024 * 1024;
export const VIDEO_READ_MAX = 256 * 1024 * 1024;
/** The most a decoded frame (JPEG from ffmpeg) or the finished WebP may be. */
export const FRAME_MAX = 12 * 1024 * 1024;
export const WEBP_MAX = 4 * 1024 * 1024;

/** ffmpeg's own demuxer for each video the page shows: "mov" reads .mp4, .m4v and .mov; "matroska" reads .webm. */
export const DEMUXER: Readonly<Record<string, string>> = Object.freeze({ ".mp4": "mov", ".m4v": "mov", ".mov": "mov", ".webm": "matroska" });
/** sharp's name for each picture the page shows. */
export const IMAGE_FORMAT: Readonly<Record<string, string>> = Object.freeze({ ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif" });

export type JobKind = "image" | "video";
const ext = (name: string) => extname(name).toLowerCase();

/** Whether a file of this name can have a preview made, and of which kind. */
export function previewKindOf(name: string): JobKind | null {
  const e = ext(name);
  if (Object.hasOwn(IMAGE_FORMAT, e)) return "image";
  if (Object.hasOwn(DEMUXER, e)) return "video";
  return null;
}

// The top-level box types an ISO / QuickTime file starts with (ISO/IEC 14496-12 and Apple's QuickTime format).
const MOV_FIRST_BOX = new Set(["ftyp", "moov", "mdat", "free", "skip", "wide", "pnot", "uuid"]);
const ascii = (b: Uint8Array, from: number, to: number) => Buffer.from(b.subarray(from, to)).toString("latin1");

/** Whether a file's first bytes are the container its extension says. `head`: at least its first 16 bytes. */
export function containerOk(name: string, head: Uint8Array): boolean {
  const demuxer = Object.hasOwn(DEMUXER, ext(name)) ? DEMUXER[ext(name)] : null;
  if (!demuxer || head.length < 12) return false;
  if (demuxer === "matroska") return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3; // EBML
  return MOV_FIRST_BOX.has(ascii(head, 4, 8));
}

/** Whether a picture's first bytes are the format its extension says. */
export function imageOk(name: string, head: Uint8Array): boolean {
  const format = Object.hasOwn(IMAGE_FORMAT, ext(name)) ? IMAGE_FORMAT[ext(name)] : null;
  if (!format || head.length < 12) return false;
  if (format === "png") return ascii(head, 0, 8) === "\x89PNG\r\n\x1a\n";
  if (format === "jpeg") return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (format === "gif") return ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a";
  return ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP";
}

/** ffmpeg's arguments for one still from a video at `seconds`, read from `input` (the job's own descriptor, by its
 *  /proc or /dev/fd name) as `demuxer`. Decoder options come before -i (they apply to the input), and every one of them
 *  is fixed here. */
export function ffmpegArgs(demuxer: string, seconds: number, input: string): string[] {
  if (!Object.values(DEMUXER).includes(demuxer)) throw new Error("not a container the page shows");
  return [
    "-nostdin", "-hide_banner", "-nostats", "-threads", "1", "-filter_threads", "1",
    "-protocol_whitelist", "file", "-f", demuxer, ...(demuxer === "mov" ? ["-enable_drefs", "0"] : []),
    "-max_pixels", String(MOST_PIXELS), "-ss", String(seconds), "-i", input,
    "-map", "0:v:0", "-an", "-sn", "-dn", "-frames:v", "1", "-vf", `scale='min(${PREVIEW_WIDTH},iw)':-2`,
    "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "pipe:1",
  ];
}

/** How long a video runs, from ffmpeg's own report of its input. */
export function durationOf(log: string): number | null {
  const m = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(log);
  const d = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : NaN;
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** What the job writes on its standard output: one line of JSON. A probe (the self-test the OS runs once before its
 *  first preview, under the very command the real jobs get) answers { probe: true }. */
export type JobAnswer = { webp: string; duration: number | null } | { refused: string } | { probe: true };
/** The refusal a job gives when FFmpeg itself couldn't be started (not there, or killed as it started): the OS says so
 *  once in its log, instead of once per video. */
export const FFMPEG_UNSTARTABLE = "ffmpeg couldn’t start";

// ── How a job is started (share preview review, Node 26: 2026-12-09) ──
// The Node job is never under a data limit (RLIMIT_DATA): V8 counts its fixed up-front reservations against it, and
// Node 26 needs about 570 MB of it just to start (it died at 512 MB with "Failed to reserve virtual memory for
// CodeRange", before writing a byte). So:
//   - FFmpeg, the native decoder a stranger's video reaches, runs under prlimit's data cap (MEMORY), no core file and a
//     CPU limit: the job starts it through prlimit (ffmpegLimits)
//   - the Node job runs under prlimit for its CPU time and no core file only; its memory is held by Node's own heap
//     limit (HEAP_MB) and sharp's pixel cap (MOST_PIXELS), with no cache and one thread
//   - where this user can make a systemd scope, the whole job (Node, sharp and FFmpeg together) also has one hard memory
//     cap, the scope's MemoryMax (MEMORY), with no swap
/** FFmpeg's data cap, and the whole job's memory cap in a systemd scope. */
export const MEMORY = 512 * 1024 * 1024;
/** The job's V8 heap. */
export const HEAP_MB = 192;
/** prlimit's settings for FFmpeg (the job adds the command after them). */
export const ffmpegLimits = (seconds: number): string[] => [`--data=${MEMORY}`, "--core=0", `--cpu=${Math.max(1, Math.ceil(seconds)) * 2}`, "--"];
/** systemd-run's settings for a job's scope (the command goes after them). */
export const scopeArgs = (): string[] => ["--user", "--scope", "--quiet", "--collect", "-p", `MemoryMax=${MEMORY}`, "-p", "MemorySwapMax=0", "--"];
/** The whole command line of a job: [program, ...arguments]. On Linux it needs prlimit (null: no job); `scope` is
 *  systemd-run when this user can make a scope. Elsewhere (a Mac, a development machine only) the job runs as it is. */
export function jobArgv(o: { node: string; job: string; kind: JobKind | "probe"; name: string; seconds: number; linux: boolean; prlimit: string | null; scope: string | null }): string[] | null {
  const node = [o.node, `--max-old-space-size=${HEAP_MB}`, o.job, o.kind, o.name, String(o.seconds)];
  if (!o.linux) return node;
  if (!o.prlimit) return null;
  // (the job is handed prlimit's path, last, to start FFmpeg under the data cap)
  const limited = [o.prlimit, "--core=0", `--cpu=${Math.max(1, Math.ceil(o.seconds)) * 2}`, "--", ...node, o.prlimit];
  // (systemd-run --scope runs the command in its own process, so the job keeps its process group and fd 3)
  return o.scope ? [o.scope, ...scopeArgs(), ...limited] : limited;
}
