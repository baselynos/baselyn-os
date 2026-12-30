// How the build cuts the program up (vite.config.ts): React and the shell in one file each, every screen on its own
// (src/screens.tsx), the saved screen's files named in the page so they come with the shell instead of after it, and
// every text file packed ahead of time (brotli and gzip, server/ui-files.ts sends them).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

type Info = { isEntry: boolean; importedIds: readonly string[] } | null;
type Ctx = { getModuleInfo: (id: string) => Info };
const REACT = /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/;

/** Everything the page's own entry imports outright, however deep: what every visit needs. Left to itself the bundler
 *  cuts this into thirty small files, one for each set of screens that shares something. */
export function shellOf(entry: string, ctx: Ctx): Set<string> {
  const seen = new Set<string>(), todo = [entry];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...(ctx.getModuleInfo(id)?.importedIds ?? []));
  }
  return seen;
}
export function shellGroups() {
  let shell: Set<string> | null = null;
  const entry = join(import.meta.dirname, "..", "src", "main.tsx");
  return [
    // React changes a few times a year, the shell with every update: apart, a browser keeps React across updates
    { name: "react", test: REACT, priority: 2 },
    { name: (id: string, ctx: Ctx) => ((shell ??= shellOf(entry, ctx)).has(id) ? "shell" : null), priority: 1 },
  ];
}

type Chunk = { type: "chunk"; fileName: string; imports: string[]; facadeModuleId: string | null; isEntry: boolean; viteMetadata?: { importedCss?: Set<string> } };
/** The files each screen needs beyond the shell's, by view. */
export function screenFiles(chunks: Chunk[]): Record<string, string[]> {
  const by = new Map(chunks.map((c) => [c.fileName, c]));
  const reach = (from: string) => {
    const files = new Set<string>(), todo = [from];
    for (let f = todo.pop(); f; f = todo.pop()) {
      if (files.has(f)) continue;
      files.add(f);
      const c = by.get(f);
      for (const css of c?.viteMetadata?.importedCss ?? []) files.add(css);
      todo.push(...(c?.imports ?? []));
    }
    return files;
  };
  const page = new Set(chunks.filter((c) => c.isEntry).flatMap((c) => [...reach(c.fileName)]));
  const out: Record<string, string[]> = {};
  for (const c of chunks) {
    const view = c.facadeModuleId && (/[\\/]src[\\/]views[\\/]([a-z]+)(?:\.tsx|[\\/]index\.tsx)$/.exec(c.facadeModuleId)?.[1] ?? (/[\\/]src[\\/]office[\\/]home\.tsx$/.test(c.facadeModuleId) ? "office" : null));
    if (view) out[view] = [...reach(c.fileName)].filter((f) => !page.has(f)).map((f) => f.replace(/^assets\//, ""));
  }
  return out;
}
// Runs in the page before anything has loaded: the screen that was open last time (lib/store.tsx) starts coming now.
// A wrong guess (another space, a link opened) costs one fetch of a screen that's fetched later anyway.
const EARLY = `(function(m){try{var s=JSON.parse(localStorage.getItem("bwos.layout.v1")||"null")||{},a=String(s.active||"view:command"),v=a.indexOf("view:")?s.view:a.slice(5);var w=window.bwosEarly={};(m[v]||[]).forEach(function(f){var p=fetch("/assets/"+f);p.catch(function(){});if(!/\\.css$/.test(f))w["assets/"+f]=p})}catch(e){}})`;
export function firstScreen(): Plugin {
  return {
    name: "bwos-first-screen", apply: "build",
    transformIndexHtml: { order: "post", handler(html, ctx) {
      const chunks = Object.values(ctx.bundle ?? {}).filter((c) => c.type === "chunk") as unknown as Chunk[];
      const files = screenFiles(chunks);
      return Object.keys(files).length ? html.replace("</head>", () => `  <script>${EARLY}(${JSON.stringify(files)})</script>\n  </head>`) : html;
    } },
  };
}

/** What runs ahead of each import() in the built page: its files first, as files (src/lib/gather.ts says why), then the
 *  import. In place of Vite's own helper, which asks for them as modules and never asks again for a stylesheet that failed. */
export function steadyLoads(): Plugin {
  const at = JSON.stringify(join(import.meta.dirname, "..", "src", "lib", "gather.ts"));
  return {
    name: "bwos-steady-loads", apply: "build", enforce: "post",
    transform: { filter: { id: /vite\/preload-helper\.js$/ }, handler: () => ({ code: `import { gather } from ${at};\nexport const __vitePreload = (load, files) => (files?.length ? gather(files).then(load) : load());`, map: null, moduleSideEffects: false }) },
  };
}

const TEXT = /\.(m?js|css|svg|json|wasm)$/;
/** Each text file of the build packed beside it, `.br` and `.gz`: the server never packs one while somebody waits. */
export function packed(): Plugin {
  let dir = "dist";
  return {
    name: "bwos-packed", apply: "build",
    configResolved(c) { dir = c.build.outDir; },
    async closeBundle() {
      const assets = join(dir, "assets");
      const files = readdirSync(assets).filter((f) => TEXT.test(f)).map((f) => join(assets, f));
      const br = promisify(brotliCompress), gz = promisify(gzip);
      const one = async (file: string) => {
        const raw = readFileSync(file);
        if (raw.length < 1024) return;
        // the highest level where it's quick; a megabyte of PDF or diagram code a step down (a tenth of the time, 6% more)
        const quality = raw.length > 600_000 ? 9 : 11;
        const [b, g] = await Promise.all([br(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } }), gz(raw, { level: 9 })]);
        if (b.length < raw.length) writeFileSync(`${file}.br`, b);
        if (g.length < raw.length) writeFileSync(`${file}.gz`, g);
      };
      const next = files[Symbol.iterator]();
      await Promise.all(Array.from({ length: 4 }, async () => { for (const f of next) await one(f); }));
    },
  };
}
