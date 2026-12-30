#!/usr/bin/env node
// The two Remotion steps the Edit Bay needs besides the render (server/motion.ts runs this; tests swap it for a fake):
//   node motion-tools.mjs bundle <base> <work> <out>
//       bundles work/src/index.ts with Remotion's own bundler into <out> (the page the live preview plays and the render
//       renders: one build for both), then checks it registers a composition. Prints one JSON line {"ok":true,"id",…}.
//   node motion-tools.mjs stills <base> <bundle> <id> <out dir> <frame,frame,…>
//       draws those frames from the bundle with Remotion's renderer, one browser for all of them: <out>/f<frame>.png.
//       Prints one JSON line per frame ({"frame":n,"file":…}) and a last {"ok":true}.
//   node motion-tools.mjs chrome <base>
//       where Remotion's headless Chrome is ({"path"}): the Chrome server/motion-chrome.sh runs, fenced.
// Every Chrome this starts is BWOS_CHROME_WRAPPER (server/motion-chrome.sh): no network beyond this machine and
// Google's fonts. Without it, nothing is started.
// <base> is the shared, read-only Remotion install (data/motion/_remotion-base): everything is loaded from there.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, sep } from "node:path";

const [cmd, base, ...rest] = process.argv.slice(2);
const need = createRequire(join(base, "node_modules", "noop.js"));
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const fail = (e) => { process.stderr.write(String(e?.stack ?? e?.message ?? e) + "\n"); process.exit(1); };
const chrome = () => {
  const w = process.env.BWOS_CHROME_WRAPPER ?? "";
  if (!w) throw new Error("no fenced Chrome given (BWOS_CHROME_WRAPPER)");
  return w;
};

// Webpack runs loaders in THIS process, and an import can name its own ("!!./x.cjs!./y"): code the model wrote, or a
// package that runs text as code (require-from-string is in the install), would then run here, on the server, with its
// files and network (Codex review, 2026-11-15, rounds 1 and 2). So: no import may name a loader at all (a "!" anywhere
// in a request stops the build before it's resolved), and the only loaders that may run are the two Remotion's own
// config names, from @remotion/bundler in the shared read-only install.
// And what goes INTO the build: only files from the job's own folder and the shared install. An import of an absolute
// path (the OS's own config, a key file) would otherwise be read here and packed into the page (Codex review round 3).
const inside = (p, roots) => { let r = p; try { r = realpathSync(p); } catch {} return roots.some((root) => r === root.slice(0, -1) || r.startsWith(root)); };
const onlyRemotionLoaders = (bundler, roots) => ({
  apply(compiler) {
    compiler.hooks.contextModuleFactory.tap("bwos-files", (cmf) => {
      cmf.hooks.afterResolve.tap("bwos-files", (data) => {
        if (!data || !inside(String(data.resource ?? ""), roots)) throw new Error(`${data?.request}: a folder outside the job can't go into the build.`);
      });
    });
    compiler.hooks.normalModuleFactory.tap("bwos-loaders", (nmf) => {
      nmf.hooks.beforeResolve.tap("bwos-loaders", (data) => {
        if (String(data.request ?? "").includes("!")) throw new Error(`${data.request}: an import can't name a loader. Import files plainly: no "!" in an import.`);
      });
      nmf.hooks.afterResolve.tap("bwos-loaders", (data) => {
        const res = String(data.createData?.resourceResolveData?.path ?? data.createData?.resource ?? "").split("?")[0];
        if (res && !res.startsWith("data:") && !inside(res, roots)) throw new Error(`${data.request}: only files in the job's own folder can go into the build.`);
        for (const l of data.createData?.loaders ?? []) {
          let p = String(l.loader ?? "");
          try { p = realpathSync(p); } catch {}
          if (!p.startsWith(bundler)) throw new Error(`${data.request} would run a loader that isn't Remotion's own (${l.loader}).`);
        }
      });
    });
  },
});

async function bundle(work, out) {
  const { bundle } = need("@remotion/bundler");
  const { selectComposition, getCompositions } = need("@remotion/renderer");
  const bundler = realpathSync(join(base, "node_modules", "@remotion", "bundler", "dist")) + sep;
  const roots = [realpathSync(work) + sep, realpathSync(join(base, "node_modules")) + sep];
  let last = -1;
  await bundle({
    entryPoint: join(work, "src", "index.ts"), outDir: out, publicDir: join(work, "public"), enableCaching: false,
    // no source maps (the preview doesn't need them and they double the folder), and only Remotion's own loaders
    webpackOverride: (c) => ({ ...c, devtool: false, plugins: [...(c.plugins ?? []), onlyRemotionLoaders(bundler, roots)] }),
    onProgress: (p) => { const s = Math.floor(p / 10) * 10; if (s !== last) { last = s; process.stderr.write(`Bundling ${s}%\n`); } },
  });
  fence(join(out, "index.html"));
  const comps = await getCompositions(out, { logLevel: "error", browserExecutable: chrome() });
  const id = comps.some((c) => c.id === "Main") ? "Main" : comps[0]?.id;
  if (!id) throw new Error("src/Root.tsx registers no <Composition> — register one with id=\"Main\"");
  const c = await selectComposition({ serveUrl: out, id, logLevel: "error", browserExecutable: chrome() });
  say({ ok: true, id, width: c.width, height: c.height, fps: c.fps, frames: c.durationInFrames });
}

// The fence (BWOS_FENCE, from server/motion.ts FENCE) goes into the built page: see there.
function fence(file) {
  const tag = process.env.BWOS_FENCE ?? "";
  if (!tag.startsWith("<meta http-equiv=\"Content-Security-Policy\" data-bwos-fence")) throw new Error("no fence given (BWOS_FENCE)");
  // first thing in the page, after any leading comments and the doctype: never inside a comment that mentions <head>
  // (the same rule as atTop in server/motion.ts)
  const html = readFileSync(file, "utf8");
  const lead = html.match(/^\uFEFF?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i)?.[0] ?? "";
  writeFileSync(file, lead + tag + html.slice(lead.length));
}

async function stills(serveUrl, id, out, list) {
  const { openBrowser, renderStill, selectComposition } = need("@remotion/renderer");
  const frames = [...new Set(list.split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 0))];
  const browser = await openBrowser("chrome", { logLevel: "error", browserExecutable: chrome() });
  try {
    const composition = await selectComposition({ serveUrl, id, puppeteerInstance: browser, logLevel: "error" });
    for (const f of frames) {
      const frame = Math.min(f, composition.durationInFrames - 1);
      const output = join(out, `f${f}.png`);
      await renderStill({ serveUrl, composition, frame, output, imageFormat: "png", puppeteerInstance: browser, overwrite: true, logLevel: "error" });
      say({ frame: f, file: output });
    }
  } finally { await browser.close({ silent: true }).catch(() => {}); }
  say({ ok: true });
}

try {
  if (cmd === "bundle") await bundle(rest[0], rest[1]);
  else if (cmd === "stills") await stills(rest[0], rest[1], rest[2], rest[3] ?? "");
  else if (cmd === "chrome") { const s = await need("@remotion/renderer").ensureBrowser({ logLevel: "error" }); say({ path: s.path ?? null }); }
  else throw new Error(`unknown step ${cmd}`);
} catch (e) { fail(e); }
