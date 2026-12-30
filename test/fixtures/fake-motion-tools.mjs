#!/usr/bin/env node
// Stands in for the Edit Bay's two steps in the Motion tests (BWOS_MOTION_TOOLS_CMD), so no Chrome or Remotion is needed:
//   bundle remotion <work> <out>          "builds" the preview: copies src/ and writes a page, then reports the
//                                         composition from src/job.ts the way server/motion-tools.mjs does
//   stills <engine> <preview> <out> <f,…>  draws each frame as a small PNG (f<frame>.png)
// Markers in what the fake model wrote steer it: BROKEN (the build fails), WRONG_SIZE (the composition ignores JOB),
// THROWS (drawing frames fails, like a composition that throws at render time).
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const [cmd, engine, src, out, list] = process.argv.slice(2);
const log = (s) => process.env.FAKE_LOG && appendFileSync(process.env.FAKE_LOG, s + "\n");
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");

if (cmd === "bundle") {
  const root = read(join(src, "src/Root.tsx")), job = read(join(src, "src/job.ts"));
  log(`BUNDLE ${JSON.stringify({ engine, secret: !!process.env.BWOS_TOKEN, chrome: process.env.BWOS_CHROME_WRAPPER ?? null, marker: root.match(/FAKE-GOOD v\d+( fixed)?/)?.[0] ?? null })}`);
  console.error("Bundling 50%");
  if (root.includes("BROKEN")) {
    console.error("Error: SyntaxError: Unexpected token (BROKEN) in src/Root.tsx:3:1");
    process.exit(1);
  }
  const n = (k) => Number(job.match(new RegExp(`${k}: (\\d+)`))?.[1] ?? 0);
  mkdirSync(out, { recursive: true });
  cpSync(join(src, "src"), join(out, "src"), { recursive: true });
  // the fence goes into the page the way motion-tools.mjs puts it there
  if (!String(process.env.BWOS_FENCE ?? "").includes("data-bwos-fence")) { console.error("no fence given (BWOS_FENCE)"); process.exit(1); }
  writeFileSync(join(out, "index.html"), `<!doctype html><html><head>${process.env.BWOS_FENCE}<title>fake bundle</title></head><body><div id="c">${root.match(/FAKE-GOOD v\d+( fixed)?/)?.[0] ?? ""}</div></body></html>\n`);
  console.error("Bundling 100%");
  const wrong = root.includes("WRONG_SIZE");
  console.log(JSON.stringify({ ok: true, id: "Main", width: wrong ? 640 : n("width"), height: wrong ? 360 : n("height"), fps: n("fps"), frames: n("durationInFrames") }));
} else if (cmd === "stills") {
  const body = read(join(src, engine === "remotion" ? "src/Root.tsx" : "index.html"));
  const frames = String(list ?? "").split(",").filter(Boolean).map(Number);
  log(`STILLS ${JSON.stringify({ engine, frames, secret: !!process.env.BWOS_TOKEN, chrome: process.env.BWOS_CHROME_WRAPPER ?? null, hf: process.env.HYPERFRAMES_BROWSER_PATH ?? null })}`);
  if (body.includes("THROWS")) {
    console.error("Error: Cannot read properties of undefined (reading 'title') at Main (src/Root.tsx:12:7)");
    process.exit(1);
  }
  mkdirSync(out, { recursive: true });
  // FAKE_STILLS_MS: a note's picture (never a build's check, which always draws frame 0) takes this long
  if (!frames.includes(0) && Number(process.env.FAKE_STILLS_MS)) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_STILLS_MS)));
  for (const f of frames) {
    // full size (as a real 1080p frame is, bigger than a note picture's 1280), so the shrinking is tested too
    await sharp({ create: { width: 1920, height: 1080, channels: 3, background: { r: 21, g: 24, b: 28 } } }).png().toFile(join(out, `f${f}.png`));
    console.log(JSON.stringify({ frame: f, file: join(out, `f${f}.png`) }));
  }
  console.log(JSON.stringify({ ok: true }));
} else {
  console.error(`unknown step ${cmd}`);
  process.exit(1);
}
