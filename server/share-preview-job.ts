// One share-page preview, made in a process of its own, never inside the OS (server/share-previews.ts starts it; the
// rules it follows are server/share-preview-decode.ts). It loads sharp and those rules and nothing of the OS: no config,
// no secrets, no data folder.
//
//   argv: the kind ("image", "video", or "probe": the OS's one self-test), the file's name (for its extension), the
//         seconds it has, and on Linux prlimit's path (FFmpeg is started through it)
//   fd 3: the file, as the share link opened and checked it (the descriptor itself, so what it reads is that file)
//   stdout: one line of JSON (share-preview-decode.ts JobAnswer): the WebP, or why it was refused
//   stderr: kept by the OS (its last 2 KB), and logged when the job ends without an answer
//
// The OS starts it (share-preview-decode.ts jobArgv) with one libuv and one libvips thread, a small V8 heap and a bare
// environment, under prlimit's CPU limit with no core file, in a systemd scope with one memory cap for the whole job
// where the machine allows it, and kills its whole process group when the job's one deadline runs out. The job itself
// has no data limit (Node 26 can't start under one); ffmpeg, its child, runs under prlimit's data cap (ffmpegLimits),
// and is killed here too if it reads past the job's one read budget (VIDEO_READ_MAX, for both tries together: what the
// first try read is taken off the second's; counted by the kernel, /proc/<pid>/io, every 10 ms on Linux) or runs past
// the deadline.
import { spawn } from "node:child_process";
import { fstatSync, readFileSync, readSync } from "node:fs";
import sharp from "sharp";
import { childEnv } from "./child-env.ts";
import {
  DEMUXER, FFMPEG_UNSTARTABLE, FRAME_MAX, IMAGE_FORMAT, IMAGE_READ_MAX, MOST_PIXELS, PREVIEW_WIDTH, VIDEO_READ_MAX, containerOk, durationOf,
  ffmpegArgs, ffmpegLimits, imageOk, type JobAnswer,
} from "./share-preview-decode.ts";

const FD = 3;
const [kind, name, seconds, prlimit] = process.argv.slice(2);
const deadline = Date.now() + Math.max(1, Number(seconds) || 1) * 1000;
const left = () => Math.max(1, Math.floor((deadline - Date.now()) / 1000));
const ext = (name.match(/\.[^.]+$/)?.[0] ?? "").toLowerCase();
/** What ffmpeg may read in all, across both tries (a smaller one only in a test run). */
const READ_BUDGET = process.env.NODE_ENV === "test" && Number(process.env.BWOS_SHARE_READ_MAX) > 0 ? Number(process.env.BWOS_SHARE_READ_MAX) : VIDEO_READ_MAX;
let readSoFar = 0; // what earlier tries read, as the kernel last counted it

sharp.concurrency(1);
sharp.cache(false);

class Refused extends Error {}
/** FFmpeg didn't start at all (not there, prlimit couldn't run it, or it died before it could read). */
class Unstartable extends Error {}
function headOf(): Buffer {
  const head = Buffer.alloc(64);
  return head.subarray(0, readSync(FD, head, 0, head.length, 0));
}

/** The whole picture, read from the descriptor, never more than IMAGE_READ_MAX bytes. */
function readImage(): Buffer {
  const size = Number(fstatSync(FD).size);
  if (size > IMAGE_READ_MAX) throw new Refused("too big");
  const out = Buffer.alloc(size);
  let at = 0;
  while (at < size) {
    const n = readSync(FD, out, at, size - at, at);
    if (n <= 0) break;
    at += n;
  }
  return out.subarray(0, at);
}

/** One JPEG still from the video at `at` seconds, and ffmpeg's report (for the length). */
function grab(demuxer: string, at: number): Promise<{ still: Buffer; log: string }> {
  return new Promise((resolve, reject) => {
    const input = process.platform === "linux" ? `/proc/self/fd/${FD}` : `/dev/fd/${FD}`;
    // the job's own environment is already bare (server/share-previews.ts); ffmpeg gets the same, through childEnv. On
    // Linux it runs under prlimit's data cap (prlimit sets the limits on itself, then becomes ffmpeg: the same process)
    const argv = ffmpegArgs(demuxer, at, input);
    const [bin, args] = prlimit ? [prlimit, [...ffmpegLimits(Number(seconds) || 1), "ffmpeg", ...argv]] : ["ffmpeg", argv];
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe", FD], env: childEnv({ bare: true }) });
    const out: Buffer[] = [];
    let size = 0, log = "", over = false;
    const stop = () => { over = true; child.kill("SIGKILL"); };
    const timer = setTimeout(stop, Math.max(100, deadline - Date.now()));
    // what ffmpeg has read so far, as the kernel counts it: a video whose index sends it reading the whole of a huge file
    // for one frame is stopped once this try and the ones before it pass the job's one budget (Linux; elsewhere the
    // deadline is the only stop). Its last count is kept for the next try.
    let seen = 0;
    const sample = () => {
      try {
        seen = Math.max(seen, Number(/rchar:\s*(\d+)/.exec(readFileSync(`/proc/${child.pid}/io`, "utf8"))?.[1] ?? 0));
        if (readSoFar + seen > READ_BUDGET) stop();
      } catch { /* it has just ended */ }
    };
    const reads = process.platform === "linux" ? setInterval(sample, 10) : null;
    const counted = () => { if (reads) { clearInterval(reads); readSoFar += seen; } };
    child.stdout!.on("data", (d: Buffer) => { size += d.length; if (size > FRAME_MAX) stop(); else out.push(d); });
    child.stderr!.on("data", (d: Buffer) => { if (log.length < 65_536) log += d; });
    child.once("error", (e) => { clearTimeout(timer); counted(); reject(new Unstartable(e.message)); });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      counted();
      if (!over && code === 0 && size > 0) return resolve({ still: Buffer.concat(out), log });
      // prlimit's own "couldn't run it" (126, 127), or killed by something other than this job before a frame: ffmpeg
      // never got going, and what it said goes to the OS's log
      if (!over && size === 0 && (code === 126 || code === 127 || (signal && signal !== "SIGKILL"))) {
        return reject(new Unstartable(`${signal ? `signal ${signal}` : `exit ${code}`}: ${log.slice(-1024)}`));
      }
      reject(new Error("no frame"));
    });
  });
}

async function run(): Promise<JobAnswer> {
  if (kind === "probe") {
    // the OS's self-test: Node, sharp and libvips start and work under the limits the real jobs get
    await sharp({ create: { width: 4, height: 4, channels: 3, background: "#808080" } }).webp().toBuffer();
    return { probe: true };
  }
  // on Linux ffmpeg only ever runs under prlimit's data cap; a job started without it refuses a video
  if (process.platform === "linux" && kind === "video" && !(prlimit && prlimit.startsWith("/"))) throw new Refused("no prlimit");
  const head = headOf();
  let still: Buffer, duration: number | null = null;
  if (kind === "image") {
    if (!imageOk(name, head)) throw new Refused("not the picture its name says");
    still = readImage();
    const meta = await sharp(still, { animated: false, limitInputPixels: MOST_PIXELS }).metadata();
    if (meta.format !== IMAGE_FORMAT[ext]) throw new Refused("not the picture its name says");
  } else if (kind === "video") {
    // a playlist, a concat list or anything else that isn't the container its name says never reaches ffmpeg
    if (!containerOk(name, head)) throw new Refused("not the video its name says");
    const demuxer = DEMUXER[ext];
    let got;
    // a clip shorter than a second: from the start (the same read budget: what the first try read counts)
    try { got = await grab(demuxer, 1); } catch (e) {
      if (e instanceof Unstartable) { process.stderr.write(`ffmpeg: ${e.message}\n`); throw new Refused(FFMPEG_UNSTARTABLE); }
      if (readSoFar >= READ_BUDGET) throw new Refused("read too much");
      got = await grab(demuxer, 0);
    }
    still = got.still;
    duration = durationOf(got.log);
  } else throw new Refused("not a kind the page previews");
  const webp = await sharp(still, { animated: false, limitInputPixels: MOST_PIXELS }).timeout({ seconds: left() }).rotate()
    .resize({ width: PREVIEW_WIDTH, height: PREVIEW_WIDTH, fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  return { webp: webp.toString("base64"), duration };
}

run().then(
  (answer) => process.stdout.write(JSON.stringify(answer) + "\n", () => process.exit(0)),
  (error) => process.stdout.write(JSON.stringify({ refused: error instanceof Refused ? error.message : "couldn’t be read" }) + "\n", () => process.exit(1)),
);
