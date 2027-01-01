// Intercepts standard Vite UI builds during a deploy/gate.sh run so every browser test reuses the single fresh
// bundle built for this commit (BWOS_GATE_DIST) in milliseconds instead of running ~92 full Vite compiles per suite.
// Activated only by test/own-data.ts when BWOS_GATE_DIST points to a valid index.html built by deploy/gate.sh.
// Any custom Vite build (resolve aliases, plugins, define, lib, ssr, etc.) or createServer() calls real Vite as usual.
import * as realVite from "vite";
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export * from "vite";

const ALLOWED_TOP_KEYS = new Set(["root", "configFile", "logLevel", "build", "cacheDir", "clearScreen", "mode"]);
const ALLOWED_BUILD_KEYS = new Set(["outDir", "emptyOutDir", "copyPublicDir", "reportCompressedSize"]);

/** Resolves symlinks on the deepest existing ancestor so non-existent targets under symlinked dirs match cleanly. */
function canonical(p: string): string {
  let cur = resolve(p);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = realpathSync(cur);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(p);
      tail.push(basename(cur));
      cur = parent;
    }
  }
}

/** True when `rel` escapes upward via `..` (not a child merely named `..cache`). */
function escapesParent(rel: string): boolean {
  return rel === ".." || rel.startsWith("../") || rel.startsWith("..\\") || isAbsolute(rel);
}

/** True when `child` is strictly inside `parent` (not equal to `parent`). */
function isStrictlyInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && !escapesParent(rel);
}

/** True when `child` is inside `parent` (strictly or equal). */
function isInsideOrSame(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || !escapesParent(rel);
}

/** True when two paths are equal or one contains the other. */
export function pathsOverlap(a: string, b: string): boolean {
  const ca = canonical(a), cb = canonical(b);
  return isInsideOrSame(ca, cb) || isInsideOrSame(cb, ca);
}

/** True only when inlineConfig asks for the repo's plain default UI bundle (no custom aliases/plugins/etc.). */
export function canReuseGateDist(
  inlineConfig: unknown,
  repoRoot: string,
  gateDist: string | undefined,
): { outDir: string; emptyOutDir: boolean; copyPublicDir: boolean } | null {
  if (!gateDist || !existsSync(join(gateDist, "index.html"))) return null;
  if (!inlineConfig || typeof inlineConfig !== "object" || Array.isArray(inlineConfig)) return null;
  const cfg = inlineConfig as Record<string, unknown>;
  for (const key of Object.keys(cfg)) {
    if (!ALLOWED_TOP_KEYS.has(key) && cfg[key] !== undefined) return null;
  }
  if (cfg.mode !== undefined && cfg.mode !== "production") return null;

  const repo = canonical(repoRoot);
  // Validate the effective root even when `root` is omitted (a test may have chdir'd to another project).
  if (cfg.root !== undefined && typeof cfg.root !== "string") return null;
  const effectiveRoot = canonical(typeof cfg.root === "string" ? cfg.root : process.cwd());
  if (effectiveRoot !== repo) return null;

  if (cfg.configFile !== undefined) {
    if (typeof cfg.configFile !== "string" || canonical(cfg.configFile) !== canonical(join(repo, "vite.config.ts"))) {
      return null;
    }
  }

  const buildCfg = cfg.build;
  if (!buildCfg || typeof buildCfg !== "object" || Array.isArray(buildCfg)) return null;
  const b = buildCfg as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!ALLOWED_BUILD_KEYS.has(key) && b[key] !== undefined) return null;
  }
  if (typeof b.outDir !== "string" || !b.outDir.trim()) return null;

  const outDir = resolve(effectiveRoot, b.outDir);
  if (pathsOverlap(outDir, gateDist)) return null;
  // Never reuse when outDir equals or contains the repository root (would overwrite or recursively delete the checkout).
  if (isInsideOrSame(repo, canonical(outDir))) return null;

  // Match Vite's default: emptyOutDir defaults to true only when outDir is strictly inside root, false when equal or outside.
  const outStrictlyInsideRoot = isStrictlyInside(canonical(outDir), effectiveRoot);
  const emptyOutDir = b.emptyOutDir !== undefined ? Boolean(b.emptyOutDir) : outStrictlyInsideRoot;

  return {
    outDir,
    emptyOutDir,
    copyPublicDir: b.copyPublicDir !== false,
  };
}

export async function build(inlineConfig?: Parameters<typeof realVite.build>[0]) {
  const repoRoot = resolve(import.meta.dirname, "..");
  const gateDist = process.env.BWOS_GATE_DIST;

  // Never allow any Vite build (reused or real) to write into or wipe the shared BWOS_GATE_DIST folder.
  if (gateDist && inlineConfig && typeof inlineConfig === "object" && !Array.isArray(inlineConfig)) {
    const cfg = inlineConfig as { root?: unknown; build?: { outDir?: unknown } };
    if (typeof cfg.build?.outDir === "string" && cfg.build.outDir.trim()) {
      const baseRoot = typeof cfg.root === "string" ? cfg.root : process.cwd();
      const target = resolve(baseRoot, cfg.build.outDir);
      if (pathsOverlap(target, gateDist)) {
        throw new Error(`Refusing to write Vite build output (${target}) overlapping shared BWOS_GATE_DIST (${gateDist})`);
      }
    }
  }

  const reuse = canReuseGateDist(inlineConfig, repoRoot, gateDist);
  if (!reuse || !gateDist) return realVite.build(inlineConfig);

  if (reuse.emptyOutDir && existsSync(reuse.outDir)) {
    if (isInsideOrSame(canonical(repoRoot), canonical(reuse.outDir))) {
      throw new Error(`Refusing to empty Vite outDir (${reuse.outDir}) containing repository root (${repoRoot})`);
    }
    rmSync(reuse.outDir, { recursive: true, force: true });
  }
  mkdirSync(reuse.outDir, { recursive: true });
  cpSync(gateDist, reuse.outDir, { recursive: true });
  if (reuse.copyPublicDir) {
    const pub = join(repoRoot, "public");
    if (existsSync(pub)) cpSync(pub, reuse.outDir, { recursive: true, force: false });
  }
  return { output: [] };
}
