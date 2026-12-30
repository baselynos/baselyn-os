import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { childEnv } from "../child-env.ts";

const MAX_INPUT = 50 * 1024 * 1024, MAX_OUTPUT = 2 * 1024 * 1024;
const MEMORY = 256 * 1024 * 1024, DEADLINE = 10_000, AT_ONCE = 2;
const LIMITER = process.platform === "linux" ? ["/usr/bin/prlimit", "/bin/prlimit"].find(existsSync) : undefined;
const JOB = join(import.meta.dirname, "pdf-picture-job.mjs"), ROOT = join(import.meta.dirname, "..", "..");
// Newer V8 reserves a code range bigger than the data cap. Node 22 fits with JIT on and needs Wasm for Response.
const V8_MODE = Number.parseInt(process.versions.node, 10) >= 24 ? ["--jitless"] : [];
let drawing = 0;

export const canDrawPdf = (size: number) => Boolean(LIMITER) && size > 0 && size <= MAX_INPUT;

/** The child only gets fd 3, the PDF the caller already opened and checked. Linux caps its writable data mappings
 *  (including native canvas buffers) as well as its heap. No child starts without the cap. The phone can request
 *  two thumbnails at once. Count children across all file stores, including ones killed but not yet reaped. */
export async function pdfPicture(fd: number, size: number, width: number, signal?: AbortSignal): Promise<Buffer | null | undefined> {
  if (drawing >= AT_ONCE || signal?.aborted) return undefined; // Try again on another look. Nothing failed on this file.
  if (!LIMITER || !canDrawPdf(size)) return null;

  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(LIMITER, [`--data=${MEMORY}`, "--core=0", "--cpu=10", "--", process.execPath,
        ...V8_MODE, "--disallow-code-generation-from-strings", "--disable-wasm-trap-handler",
        "--v8-pool-size=1", "--max-old-space-size=96", "--max-semi-space-size=4",
        "--permission", "--allow-addons", `--allow-fs-read=${JOB}`, `--allow-fs-read=${join(ROOT, "package.json")}`,
        `--allow-fs-read=${realpathSync(join(ROOT, "node_modules"))}`, JOB, String(size), String(width),
      ], {
        stdio: ["ignore", "pipe", "ignore", fd],
        // Keep the native pools small. Canvas must only use fonts provided by PDF.js or embedded in the file.
        env: childEnv({ bare: true, standIns: false, extra: {
          MALLOC_ARENA_MAX: "1", UV_THREADPOOL_SIZE: "1", RAYON_NUM_THREADS: "1", DISABLE_SYSTEM_FONTS_LOAD: "1",
        } }),
      });
    } catch { resolve(null); return; }

    drawing++;
    const parts: Buffer[] = [];
    let bytes = 0, finished = false;
    const finish = (picture: Buffer | null | undefined) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(picture);
    };
    const kill = (answer: null | undefined) => { child.kill("SIGKILL"); finish(answer); };
    const abort = () => kill(undefined);
    const timer = setTimeout(() => kill(null), DEADLINE);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout!.on("data", (part: Buffer) => {
      if (finished) return;
      bytes += part.length;
      if (bytes > MAX_OUTPUT) kill(null);
      else parts.push(part);
    });
    child.once("error", () => finish(null));
    child.once("close", (code) => {
      drawing--;
      if (finished || code !== 0 || bytes < 12) { finish(null); return; }
      const picture = Buffer.concat(parts, bytes);
      finish(picture.toString("ascii", 0, 4) === "RIFF" && picture.toString("ascii", 8, 12) === "WEBP" ? picture : null);
    });
  });
}
