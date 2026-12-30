#!/usr/bin/env node
// Stands in for Remotion / HyperFrames in the Motion tests (BWOS_MOTION_RENDER_CMD <engine> <work dir> <out.mp4>):
// reads the composition the fake model wrote, prints progress like the real CLIs, and makes a tiny real MP4 with
// ffmpeg — so the pipeline (poster frame, Library) runs for real without Chrome.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const [engine, work, out] = process.argv.slice(2);
const src = readFileSync(join(work, engine === "remotion" ? "src/Root.tsx" : "index.html"), "utf8");
const env = { width: process.env.MOTION_WIDTH, height: process.env.MOTION_HEIGHT, fps: process.env.MOTION_FPS, frames: process.env.MOTION_FRAMES };
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `RENDER ${JSON.stringify({ engine, cwd: process.cwd(), work, env, chrome: process.env.BWOS_CHROME_WRAPPER ?? null, hf: process.env.HYPERFRAMES_BROWSER_PATH ?? null, secret: !!process.env.BWOS_TOKEN, npm: Object.keys(process.env).filter((k) => /^npm_config_|^NPM_CONFIG_/i.test(k)), marker: src.match(/FAKE-GOOD v\d+( fixed)?/)?.[0] ?? null })}\n`);
if (src.includes("HANG_RENDER")) {
  if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG + ".render.pid", String(process.pid));
  setInterval(() => {}, 1 << 30);
} else if (src.includes("BROKEN")) {
  console.log("Bundling 100%");
  console.error("Error: SyntaxError: Unexpected token (BROKEN) in src/Root.tsx:3:1");
  process.exit(1);
} else {
  const n = Number(env.frames) || 30;
  for (const f of [0.25, 0.5, 1]) console.log(`Rendered ${Math.round(n * f)}/${n}`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=0x15181C:s=160x90:d=${n / (Number(env.fps) || 30)}`, "-pix_fmt", "yuv420p", out]);
}
