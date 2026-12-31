// The core modules an add-on imports when it loads must never lead back to the add-ons themselves (2026-12-09: the owner's
// OS didn't start for 9 minutes). The OS loads its add-ons through addons/server.ts, and an add-on's server files read
// core modules at their top level (secure-intake.ts reads OWNER from server/instance.ts). When one of those core modules
// imports, through any chain of static imports, something that imports addons/server.ts, the add-ons are loaded while
// that core module is still being set up, and the add-on finds it empty: "Cannot access 'OWNER' before initialization".
// Main's own suite never loads an add-on (main keeps addons/server.ts empty), so it can't see this happen; this test
// reads the import graph instead. Only static imports count (an `import type` is erased, and an `import()` inside a
// function runs later). It holds on main (the core modules the add-ons on the bruce branch import today, listed below)
// and on any branch with add-ons (every core module its add-on server files import, found by walking from
// addons/server.ts).
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const REPO = resolve(import.meta.dirname, "..");
const ADDONS = "addons/server.ts";
/** The core modules the add-ons' server files on the bruce branch import directly (fc27a1a5, 2026-12-09), so main
 *  holds to them even though it has no add-ons. A branch with add-ons adds its own below. */
const ADDON_IMPORTS = [
  "server/addon-kit.ts", "server/audio-fetch.ts", "server/child-env.ts", "server/comms.ts", "server/config.ts",
  "server/content-files.ts", "server/content.ts", "server/features.ts", "server/files.ts", "server/instagram.ts",
  "server/instance.ts", "server/mira.ts", "server/notify.ts", "server/people.ts", "server/redact.ts",
  "server/talk.ts", "server/timers.ts", "server/urls.ts", "server/video.ts",
  "src/lib/calendar.ts", "src/lib/family.ts", "src/lib/when.ts",
];

/** The same for the browser's side: addons/client.ts is what `src/lib/spaces.ts`, `nav.ts` and the like read the add-ons
 *  from, and an add-on's client.ts and its samples read these core modules as they load (2026-12-30: the demo pictures
 *  asked lib/instance.ts whose OS it is, and main + bruce didn't start). */
const CLIENT = "addons/client.ts";
const CLIENT_IMPORTS = ["src/lib/addon.ts", "src/lib/demo-helpers.ts", "src/lib/demo-lesson.ts", "src/lib/family.ts", "src/lib/when.ts"];

const cache = new Map<string, string[]>();
/** A file's static imports that load something at run time, as repo paths (packages and node: built-ins left out). */
function importsOf(file: string, root: string): string[] {
  const key = `${root}\n${file}`;
  const seen = cache.get(key);
  if (seen) return seen;
  const abs = join(root, file);
  const sf = ts.createSourceFile(abs, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  for (const st of sf.statements) {
    let spec: ts.Expression | undefined;
    if (ts.isImportDeclaration(st)) {
      if (st.importClause?.isTypeOnly) continue; // `import type …`: erased
      spec = st.moduleSpecifier;
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier) {
      if (st.isTypeOnly) continue;
      spec = st.moduleSpecifier;
    }
    if (!spec || !ts.isStringLiteral(spec) || !spec.text.startsWith(".")) continue;
    const to = resolveFrom(dirname(abs), spec.text, root);
    if (to) out.push(to);
  }
  cache.set(key, out);
  return out;
}
function resolveFrom(dir: string, spec: string, root: string): string | null {
  const base = resolve(dir, spec);
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(p) && statSync(p).isFile() && /\.(?:tsx?|mts)$/.test(p)) return relative(root, p);
  }
  return null;
}

/** The chain of static imports from `from` to `to`, shortest first, or null when there's none. */
function chain(from: string, to: string, root: string): string[] | null {
  const back = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const at = queue.shift()!;
    if (at === to) {
      const path: string[] = [];
      for (let p: string | null = at; p !== null; p = back.get(p) ?? null) path.unshift(p);
      return path;
    }
    for (const next of importsOf(at, root)) if (!back.has(next)) { back.set(next, at); queue.push(next); }
  }
  return null;
}
const words = (path: string[]) => `${path[0]} imports ${path.slice(1).join(", which imports ")}`;

/** The core modules the add-ons on this branch import (walking from addons/server.ts, or addons/client.ts, through the
 *  add-ons' own files). */
function branchAddonImports(root: string, from = ADDONS): string[] {
  const core = new Set<string>(), seen = new Set<string>([from]), queue = [from];
  while (queue.length) {
    for (const next of importsOf(queue.shift()!, root)) {
      if (!next.startsWith("addons/")) { core.add(next); continue; }
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return [...core];
}

/** Every core module an add-on imports that leads back to addons/server.ts (or addons/client.ts), each with its chain in
 *  plain words. */
export function loops(root = REPO, to = ADDONS, listed = ADDON_IMPORTS): string[] {
  const roots = [...new Set([...listed.filter((f) => existsSync(join(root, f))), ...branchAddonImports(root, to)])].sort();
  const out: string[] = [];
  for (const r of roots) {
    const path = chain(r, to, root);
    if (path) out.push(`${words(path)}. An add-on that imports ${r} would be loaded before ${r} is ready.`);
  }
  return out;
}

test("no core module an add-on imports leads back to the add-ons through its static imports", () => {
  const found = loops();
  assert.deepEqual(found, [], `The add-ons would load while a core module they read is still being set up:\n${found.join("\n")}`);
});

test("nor does one an add-on's browser side reads as it loads", () => {
  const found = loops(REPO, CLIENT, CLIENT_IMPORTS);
  assert.deepEqual(found, [], `The add-ons would load while a core module they read is still being set up:\n${found.join("\n")}`);
  assert.ok(chain("src/lib/instance.ts", CLIENT, REPO), "lib/instance.ts leads to the add-ons: the one these must keep clear of");
});

test("the walk follows what it should: a real chain is found, a type-only import isn't one", () => {
  // the one importer of the add-ons by design: the server's entry
  assert.ok(chain("server/index.ts", ADDONS, REPO), "server/index.ts loads the add-ons");
  // every listed module is really there on this branch (a rename would quietly leave it unguarded)
  for (const f of [...ADDON_IMPORTS, ...CLIENT_IMPORTS]) assert.ok(existsSync(join(REPO, f)), `${f} is still there (or the list is updated)`);
  // addons/server.ts on main imports only a type: nothing from it is loaded
  const src = readFileSync(join(REPO, ADDONS), "utf8");
  if (/^import type /m.test(src) && !/^import (?!type )/m.test(src)) assert.deepEqual(importsOf(ADDONS, REPO), []);
});
