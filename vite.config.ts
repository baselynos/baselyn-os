import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { firstScreen, packed, shellGroups, steadyLoads } from "./scripts/build-pieces.ts";

const configUrl = new URL("./bwos.config.json", import.meta.url);
const config = existsSync(configUrl) ? JSON.parse(readFileSync(configUrl, "utf8")) : { port: Number(process.env.BWOS_PORT) || 4100 };
const api = `http://127.0.0.1:${config.port ?? 4100}`;

// Excalidraw (Content → Boards) loads its fonts from EXCALIDRAW_ASSET_PATH. Ship them with the app instead of the
// default CDN, so boards work on the LAN and offline: copied into public/ (gitignored) once per package version.
function excalidrawAssets() {
  const src = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
  const dest = "public/excalidraw-assets/fonts";
  const stamp = "public/excalidraw-assets/.version";
  const version = JSON.parse(readFileSync("node_modules/@excalidraw/excalidraw/package.json", "utf8")).version;
  if (existsSync(src) && (!existsSync(stamp) || readFileSync(stamp, "utf8") !== version)) {
    cpSync(src, dest, { recursive: true });
    writeFileSync(stamp, version);
  }
  return { name: "excalidraw-assets" };
}

// In development Vite serves index.html, so it asks the OS server for what that server writes into the page in
// production (server/instance.ts): whose OS it is, the feature switches, the skin. The skin's stylesheet goes at the end
// of <body> here, after the <style> tags Vite adds to <head> as modules load. No server, or a token on it: the defaults.
function instanceShell() {
  return {
    name: "bwos-instance",
    apply: "serve" as const,
    async transformIndexHtml(html: string) {
      try {
        const r = await fetch(`${api}/os/api/shell`, { signal: AbortSignal.timeout(1500) });
        if (!r.ok) return html;
        const { head, tail } = (await r.json()) as { head: string; tail: string };
        return html.replace("</head>", () => `${head}</head>`).replace("</body>", () => `${tail}</body>`);
      } catch { return html; }
    },
  };
}

// pdf.js (Office → PDF) fetches its character maps, the standard 14 fonts, its image decoders and a colour profile at
// run time. Ship them with the app instead of a CDN, for the same reason: copied into public/pdfjs/ (gitignored) once
// per package version.
function pdfjsAssets() {
  const src = "node_modules/pdfjs-dist";
  const stamp = "public/pdfjs/.version";
  const version = JSON.parse(readFileSync(`${src}/package.json`, "utf8")).version;
  if (existsSync(src) && (!existsSync(stamp) || readFileSync(stamp, "utf8") !== version)) {
    for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) if (existsSync(`${src}/${dir}`)) cpSync(`${src}/${dir}`, `public/pdfjs/${dir}`, { recursive: true });
    writeFileSync(stamp, version);
  }
  return { name: "pdfjs-assets" };
}

export default defineConfig({
  cacheDir: process.env.BWOS_VITE_CACHE_DIR || process.env.BWOS_VITE_CACHE || "node_modules/.vite",
  plugins: [react(), excalidrawAssets(), pdfjsAssets(), instanceShell(), firstScreen(), steadyLoads(), packed()],
  build: { chunkSizeWarningLimit: 2000, rolldownOptions: { output: { codeSplitting: { groups: shellGroups() } } } },
  // module workers (run.ts starts the PDF worker with type "module"), so a worker can load parts of itself lazily: the
  // PDF worker brings in pdf.js only when a redaction is checked
  worker: { format: "es" },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/os": { target: api, ws: true },
      "/share/p": { target: api },
    },
  },
});
