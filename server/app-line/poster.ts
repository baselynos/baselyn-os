// A video's poster frame for a phone's file row: one frame, taken by ffmpeg from a file the caller has already opened
// and checked (fence.ts), never from a path a phone named. The checked descriptor itself is handed to ffmpeg as its
// fd 3, so what it reads is exactly the file that was checked, even if the name is swapped a moment later.
//   - no shell (spawn with an argument list), no stdin, an allowlisted environment (child-env.ts)
//   - input through the `file` protocol only, with its demuxer named from the extension: no probing, so a file that is
//     really a playlist (HLS, concat) can't make ffmpeg open anything else, on this machine or the network
//   - one decoding thread and one filter thread, no frame over 16 megapixels decoded, and a picture no bigger than
//     320 x 568 out, however odd the video's shape
//   - 5 seconds a try, then it is killed; at most 16 MB of picture back; never started for a look already given up
// Anything that goes wrong is null: the phone keeps its plain Video badge.
import { spawn } from "node:child_process";
import { extname } from "node:path";
import sharp from "sharp";
import { childEnv } from "../child-env.ts";

const POSTER_WIDTH = 320, POSTER_HEIGHT = 568, MOST_PIXELS = 16 * 1024 * 1024;
const TRY_MS = 5000, MOST_OUT = 16 * 1024 * 1024;
// ffmpeg's own demuxer names: "mov" reads .mp4 and .mov alike, "matroska" reads .webm.
const DEMUXER: Record<string, string> = { ".mp4": "mov", ".m4v": "mov", ".mov": "mov", ".webm": "matroska" };

// When ffmpeg was last found missing: for a while after, no video is offered a poster (a row keeps its Video tag
// rather than wait on a picture that can't come). Looked for again after that, so installing ffmpeg needs no restart.
let missingAt = 0;
const MISSING_MS = 10 * 60_000;

/** Whether a file of this name can have a poster made here. */
export const posterable = (name: string) => Object.hasOwn(DEMUXER, extname(name).toLowerCase()) && Date.now() - missingAt >= MISSING_MS;

function frameAt(fd: number, demuxer: string, seconds: number, signal?: AbortSignal) {
  return new Promise<Buffer | null>((done) => {
    // (a listener added to a signal that has already fired never runs: a look given up before now starts nothing)
    if (signal?.aborted) { done(null); return; }
    const input = process.platform === "linux" ? "/proc/self/fd/3" : "/dev/fd/3";
    const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", "1",
      "-threads", "1", "-max_pixels", String(MOST_PIXELS), "-protocol_whitelist", "file", "-f", demuxer, "-ss", String(seconds), "-i", input,
      "-map", "0:v:0", "-frames:v", "1", "-an", "-sn", "-dn", "-threads", "1",
      "-vf", `scale='min(${POSTER_WIDTH},iw)':'min(${POSTER_HEIGHT},ih)':force_original_aspect_ratio=decrease`, "-f", "image2pipe", "-vcodec", "png", "pipe:1"];
    let child: ReturnType<typeof spawn>;
    try { child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "ignore", fd], env: childEnv({ bare: true }) }); }
    catch { done(null); return; }
    const parts: Buffer[] = [];
    let size = 0, over = false;
    const stop = () => { over = true; child.kill("SIGKILL"); };
    const timer = setTimeout(stop, TRY_MS);
    signal?.addEventListener("abort", stop, { once: true });
    child.stdout!.on("data", (part: Buffer) => {
      size += part.length;
      if (size > MOST_OUT) stop();
      else parts.push(part);
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (error.code === "ENOENT") missingAt = Date.now(); // (no ffmpeg on this machine)
      done(null);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      done(!over && code === 0 && size > 0 ? Buffer.concat(parts) : null);
    });
  });
}

/** A small WebP of the video open on `fd` (named `name`), a second in, or its first frame for a clip shorter than
 *  that. Null when there is none. */
export async function posterOf(fd: number, name: string, signal?: AbortSignal): Promise<Buffer | null> {
  const demuxer = DEMUXER[extname(name).toLowerCase()];
  if (!demuxer || signal?.aborted) return null;
  const frame = await frameAt(fd, demuxer, 1, signal) ?? (signal?.aborted ? null : await frameAt(fd, demuxer, 0, signal));
  if (!frame || signal?.aborted) return null;
  return sharp(frame, { animated: false }).resize({ width: POSTER_WIDTH, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer().catch(() => null);
}
