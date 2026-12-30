#!/usr/bin/env node
// Deterministic add-on manifest loader (addons/<id>/addon.json -> addons/{defs,client,ui,server}.ts).
//
// Preserves any manually-listed add-ons already present in the four entry files (so branches like `bruce`
// with non-manifest add-ons stay 100% untouched), while adding/updating/removing every add-on that ships
// an `addons/<id>/addon.json` manifest (or was previously synced by this script).
//
// A list is read line by line, and only lines this script knows are kept: comments, `import type …` lines, one
// default import per add-on part (`import x from "./<folder>/<file>";`, either quote), the list's opening and closing
// lines, and one name per entry, each an import above. Anything else (an inline entry, a named or namespace import, a
// helper, a name in the list with no import, an import that isn't in the list) stops the sync with the list's name
// (an Error with `unsupported`), so a hand-made line is never quietly dropped. Neither addons/ nor a list may be a
// link; each list is written whole (a new file beside it, then a rename), never through one.
//
// Usage:
//   node scripts/sync-addons.mjs          # sync the current repo's addons/
//   node scripts/sync-addons.mjs --check  # exit 1 if any of the 4 lists would change
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const ENTRY_RE = /^[a-zA-Z0-9._/-]{1,120}\.(?:ts|tsx)$/;

const KINDS = [
  {
    key: "defs",
    file: "defs.ts",
    typeImport: 'import type { AddonDef } from "../src/lib/addon.ts";',
    header: [
      "// The add-ons on this branch: switches, the routes behind each, why one is absent (src/lib/addon.ts AddonDef).",
      "// Main keeps this list EMPTY. A branch that carries add-ons adds one import and one entry per add-on, and nothing else",
      "// in main's files, so main's updates merge into it cleanly (addons/README.md).",
    ],
    declOpen: "export const ADDON_DEFS = [",
    declClose: "] as const satisfies readonly AddonDef[];",
    defaultFile: "addon.ts",
  },
  {
    key: "client",
    file: "client.ts",
    typeImport: 'import type { AddonClient } from "../src/lib/addon.ts";',
    header: [
      "// The add-ons on this branch: sidebar entries, tab kinds, Help topics, demo samples (src/lib/addon.ts AddonClient).",
      "// No React here: the server and the tests read it too. Main keeps this list EMPTY (addons/README.md).",
    ],
    declOpen: "export const ADDON_CLIENTS = [",
    declClose: "] as const satisfies readonly AddonClient[];",
    defaultFile: "client.ts",
  },
  {
    key: "ui",
    file: "ui.ts",
    typeImport: 'import type { AddonUi } from "../src/lib/addon-ui.ts";',
    header: [
      "// The add-ons on this branch: their screens (src/lib/addon-ui.ts AddonUi). The UI only (Vite); never imported by the",
      "// server or the Node tests. Main keeps this list EMPTY (addons/README.md).",
    ],
    declOpen: "export const ADDON_UIS: readonly AddonUi[] = [",
    declClose: "];",
    defaultFile: "ui.tsx",
  },
  {
    key: "server",
    file: "server.ts",
    typeImport: 'import type { ServerAddon } from "../server/addon-kit.ts";',
    header: [
      "// The add-ons on this branch: their routes, loops, agent actions and calendar sources (server/addon-kit.ts",
      "// ServerAddon). The server only. Main keeps this list EMPTY (addons/README.md).",
    ],
    declOpen: "export const SERVER_ADDONS: readonly ServerAddon[] = [",
    declClose: "];",
    defaultFile: "server.ts",
  },
];

const ident = (id) => {
  const clean = id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase()).replace(/[^a-zA-Z0-9_]/g, "_");
  return /^[0-9]/.test(clean) ? `_${clean}` : clean;
};

/** Validate and read one `addons/<id>/addon.json` manifest. */
export function readAddonManifest(addonsDir, folder) {
  if (!ID_RE.test(folder)) throw new Error(`Invalid add-on folder name "${folder}"`);
  const dir = join(addonsDir, folder);
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`Add-on "${folder}" must be a real directory`);
  const manifestPath = join(dir, "addon.json");
  if (!existsSync(manifestPath)) return null;
  if (lstatSync(manifestPath).isSymbolicLink()) throw new Error(`Add-on "${folder}" addon.json cannot be a symlink`);
  const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Add-on "${folder}" addon.json must be an object`);
  if (raw.id !== folder) throw new Error(`Add-on "${folder}" addon.json id must match folder name ("${folder}")`);
  if (typeof raw.name !== "string" || !raw.name.trim()) throw new Error(`Add-on "${folder}" addon.json needs a name`);
  if (typeof raw.version !== "string" || !raw.version.trim()) throw new Error(`Add-on "${folder}" addon.json needs a version`);
  if (typeof raw.description !== "string" || !raw.description.trim()) throw new Error(`Add-on "${folder}" addon.json needs a description`);

  const realDir = realpathSync(dir);
  const entry = {};
  for (const kind of KINDS) {
    const specified = raw.entry?.[kind.key];
    const rel = typeof specified === "string" && specified.trim()
      ? specified.trim().replace(/^\.\//, "")
      : existsSync(join(dir, kind.defaultFile)) ? kind.defaultFile : null;
    if (!rel) continue;
    if (!ENTRY_RE.test(rel) || rel.includes("..")) throw new Error(`Add-on "${folder}" invalid ${kind.key} entry "${rel}"`);
    const abs = resolve(dir, rel);
    if (!existsSync(abs) || lstatSync(abs).isSymbolicLink()) throw new Error(`Add-on "${folder}" missing or linked ${kind.key} entry "${rel}"`);
    const realAbs = realpathSync(abs);
    if (realAbs !== realDir && !realAbs.startsWith(realDir + sep)) throw new Error(`Add-on "${folder}" ${kind.key} entry escapes add-on folder`);
    entry[kind.key] = `./${folder}/${relative(dir, abs).split(sep).join("/")}`;
  }
  return {
    id: raw.id,
    name: raw.name.trim(),
    version: raw.version.trim(),
    description: raw.description.trim(),
    author: typeof raw.author === "string" ? raw.author.trim() : "",
    category: typeof raw.category === "string" ? raw.category.trim() : "General",
    verified: raw.verified === true,
    permissions: Array.isArray(raw.permissions) ? raw.permissions.filter((p) => typeof p === "string") : [],
    installedBy: raw.installedBy === "catalog" ? "catalog" : "manual",
    source: raw.source && typeof raw.source === "object" ? raw.source : undefined,
    entry,
  };
}

const IMPORT_RE = /^import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+(["'])(\.\/([a-z][a-z0-9-]*)\/[^"'\s]+)\2\s*;?\s*(\/\/.*)?$/;
const TYPE_IMPORT_RE = /^import\s+type\s+\{[^}]*\}\s+from\s+(["'])[^"']+\1\s*;?\s*(?:\/\/.*)?$/;
const OPEN_RE = /^export\s+const\s+[A-Z][A-Z0-9_]*(?:\s*:\s*[^=]+)?\s*=\s*\[\s*$/;
const ITEM_RE = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*,?\s*(?:\/\/.*)?$/;
const CLOSE_RE = /^\]\s*(?:as\s+const\s*)?(?:satisfies\s+[^;]+)?;?\s*(?:\/\/.*)?$/;

/** A list line this script doesn't know: the sync stops, naming the list (never a line dropped quietly). */
function unsupported(file, why) {
  return Object.assign(new Error(`addons/${file} has a line the add-on sync can't keep (${why}); fix it by hand, then sync again`), { unsupported: file });
}

/** Read existing non-manifest entries from an `addons/<kind>.ts` file so manual branches like `bruce` stay untouched.
 *  `text` stands in for the file's contents (the updater passes the list as committed); omitted, the file is read.
 *  Every line has to be one this script knows (see the top of this file), or it throws. */
function existingManualEntries(filePath, manifestIds, text, strict = false) {
  const file = filePath.split(/[\\/]/).pop();
  if (text === undefined) {
    if (!existsSync(filePath)) return [];
    text = readFileSync(filePath, "utf8");
  }
  const imports = [];
  const items = [];
  let where = "top"; // top → list → end
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    if (where === "top") {
      if (TYPE_IMPORT_RE.test(line)) continue;
      const m = IMPORT_RE.exec(line);
      if (m) { imports.push({ name: m[1], spec: m[3], folder: m[4], isManifest: /^\/\/\s*@bwos-manifest\b/.test(m[5] ?? "") }); continue; }
      if (OPEN_RE.test(line)) { where = "list"; continue; }
      throw unsupported(file, /^import\b/.test(line) ? "an import of another kind" : "a line outside the list");
    } else if (where === "list") {
      if (CLOSE_RE.test(line)) { where = "end"; continue; }
      const m = ITEM_RE.exec(line);
      if (!m) throw unsupported(file, "an entry that isn't one name");
      items.push(m[1]);
    } else {
      throw unsupported(file, "a line after the list");
    }
  }
  if (where !== "end") throw unsupported(file, "the list isn't closed");
  const imported = new Set(imports.map((i) => i.name));
  const listed = new Set(items);
  if (items.some((n) => !imported.has(n))) throw unsupported(file, "a name in the list with no import");
  if (imports.some((i) => !listed.has(i.name))) throw unsupported(file, "an import that isn't in the list");
  if (new Set(imports.map((i) => i.name)).size !== imports.length || listed.size !== items.length) throw unsupported(file, "a name twice");

  const out = [];
  for (const { name, spec, folder, isManifest } of imports) {
    if (isManifest || manifestIds.has(folder)) continue;
    // Drop orphaned entries whose target file no longer exists (strict: say so instead; a staged copy for a Catalog
    // check must never lose a hand-wired add-on quietly)
    const target = resolve(dirname(filePath), spec);
    if (!existsSync(target)) {
      if (strict) throw Object.assign(new Error(`Add-on "${folder}" is wired in ${filePath} but ${spec} is missing`), { orphan: folder });
      continue;
    }
    out.push({ name, spec, folder });
  }
  return out;
}

/** addons/ and each list as plain folder and files (never links): an Error with `linked` otherwise. */
function assertPlainLists(addonsDir) {
  const st = lstatSync(addonsDir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw Object.assign(new Error("addons/ is a link or not a folder"), { linked: "addons" });
  for (const kind of KINDS) {
    const p = join(addonsDir, kind.file);
    let ls = null;
    try { ls = lstatSync(p); } catch (e) { if (e?.code !== "ENOENT") throw e; }
    if (ls && (ls.isSymbolicLink() || !ls.isFile())) throw Object.assign(new Error(`addons/${kind.file} is a link or not a plain file`), { linked: kind.file });
  }
}

/** Write `text` as `filePath`, whole: a new file beside it (never one that's there), then a rename over it. */
function writeWhole(filePath, text) {
  const tmp = `${filePath}.${process.pid}-${Math.random().toString(16).slice(2, 10)}.tmp`;
  try {
    writeFileSync(tmp, text, { encoding: "utf8", flag: "wx", mode: 0o644 });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** The four list files' names, in a fixed order. */
export const ADDON_LIST_FILES = KINDS.map((k) => k.file);

/** What the four lists should hold for addons/ as it is now, without writing anything: `files` maps each list's name
 *  to its text. `baseTexts` stands in for the lists' current contents (missing names are read from disk), so the
 *  updater can ask what the committed lists plus this folder's add-ons would be. */
export function planAddons(rootDir, { baseTexts = {}, strict = false } = {}) {
  const addonsDir = join(resolve(rootDir), "addons");
  if (!existsSync(addonsDir)) throw new Error(`Missing addons directory at ${addonsDir}`);
  assertPlainLists(addonsDir);
  const manifests = [];
  for (const entry of readdirSync(addonsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const m = readAddonManifest(addonsDir, entry.name);
    if (m) manifests.push(m);
  }
  const manifestIds = new Set(manifests.map((m) => m.id));
  const files = {};

  for (const kind of KINDS) {
    const filePath = join(addonsDir, kind.file);
    const manual = existingManualEntries(filePath, manifestIds, Object.hasOwn(baseTexts, kind.file) ? baseTexts[kind.file] : undefined, strict);
    const generated = manifests
      .filter((m) => m.entry[kind.key])
      .map((m) => ({ name: ident(m.id), spec: m.entry[kind.key], folder: m.id, manifest: true }));

    const all = [...manual.map((x) => ({ ...x, manifest: false })), ...generated];
    const lines = [
      ...kind.header,
      kind.typeImport,
      ...all.map((x) => `import ${x.name} from "${x.spec}";${x.manifest ? " // @bwos-manifest" : ""}`),
      "",
      kind.declOpen,
      ...all.map((x) => `  ${x.name},`),
      kind.declClose,
      "",
    ];
    files[kind.file] = lines.join("\n");
  }
  return { manifests, files };
}

// Synchronize addons/{defs,client,ui,server}.ts from addons/<id>/addon.json manifests + preserved manual entries.
export function syncAddons(rootDir, { check = false, strict = false } = {}) {
  const addonsDir = join(resolve(rootDir), "addons");
  const { manifests, files } = planAddons(rootDir, { strict });
  const changed = [];
  for (const kind of KINDS) {
    const filePath = join(addonsDir, kind.file);
    const next = files[kind.file];
    assertPlainLists(addonsDir); // again right before each write: never through a link put there meanwhile
    const prev = existsSync(filePath) ? readFileSync(filePath, "utf8") : "";
    if (next !== prev) {
      changed.push(kind.file);
      if (!check) writeWhole(filePath, next);
    }
  }
  return { manifests, manifestIds: manifests.map((m) => m.id), changed };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const res = syncAddons(root, { check });
  if (check && res.changed.length) {
    console.error(`addons lists out of sync: ${res.changed.join(", ")}. Run: node scripts/sync-addons.mjs`);
    process.exit(1);
  }
  console.log(`addons synced (${res.manifests.length} manifest add-on${res.manifests.length === 1 ? "" : "s"}, ${res.changed.length} file${res.changed.length === 1 ? "" : "s"} updated)`);
}
