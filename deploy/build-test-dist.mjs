// Builds the UI bundle once for a deploy/gate.sh run, into a throwaway folder the gate owns and removes on exit.
// Browser tests reuse this exact commit's build via test/vite-reuse.ts instead of rebuilding Vite ~92 times per run.
import { build } from "vite";
import { resolve } from "node:path";

const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: node deploy/build-test-dist.mjs <outDir>");
  process.exit(2);
}
const root = resolve(import.meta.dirname, "..");
await build({
  root,
  configFile: resolve(root, "vite.config.ts"),
  logLevel: "error",
  build: { outDir: resolve(outDir), emptyOutDir: true, copyPublicDir: false },
});
