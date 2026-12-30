// Catalog add-ons that are installed on this OS: the durable list, staged copies, and the checks a change has to pass
// before it touches the running OS (server/catalog.ts installs and removes; deploy/template/update.sh and
// server/catalog-cli.ts check them again on every core update).
//
//   - The list (addons/.catalog.json, next to the add-ons, never in git): every add-on the catalog installed, with what it
//     was pinned to and a SHA-256 of every file as installed. It's how a core update knows which add-ons to keep, which
//     lines in the four add-on lists are the catalog's own, and whether an add-on's files are still as installed.
//   - A staged copy: a throwaway folder holding a copy of the OS's code (or a core release from git) plus the add-ons as
//     they'd be after the change, with the four lists made for it. It's made only inside a private folder, followed
//     one name at a time from a folder the caller trusts (the OS's data folder, the user's home): every one on the way
//     a real folder (never a link) owned by this user that no one else, not even this user's group, can write to.
//     Every path written is checked to stay inside it, and nothing in it is ever a link except the node_modules link
//     this module makes itself. A core release with a link anywhere in it is refused, never quietly trimmed.
//   - Paths into the OS's code are followed one folder at a time from its (resolved) top, refusing a link anywhere on
//     the way (safeJoin), so a link planted at addons/ or addons/.catalog.json can't send a read or a write elsewhere.
//   - The checks run in the staged copy, never in the running OS: the type check, the interface build, and a smoke test
//     that loads each add-on's parts in a separate Node process with its own throwaway config, data and home folders.
// Imports no config (server/catalog-cli.ts runs it from the updater, outside the server), and every child it starts
// gets childEnv().
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ADDON_LIST_FILES, planAddons, readAddonManifest, syncAddons } from "../scripts/sync-addons.mjs";
import { childEnv } from "./child-env.ts";

export const ADDON_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
/** The list's name in addons/ (a dot file: the add-on lists and the folder scan skip it). */
export const LIST_NAME = ".catalog.json";
/** The four add-on lists (addons/defs.ts, client.ts, ui.ts, server.ts). */
export const LIST_FILES: readonly string[] = ADDON_LIST_FILES;
/** Put in every catalog add-on's folder so git never picks it up (an agent's `git add -A` on a branch, a merge's status). */
const FOLDER_GITIGNORE = "# Installed from the Add-ons & Skins catalog: kept out of git (addons/.catalog.json lists it).\n*\n";
const MAX_OUTPUT = 512 * 1024;

export type InstalledFile = { path: string; sha256: string };
export type InstalledAddon = {
  id: string;
  name: string;
  version: string;
  /** the catalog commit it was pinned to, and the catalog's bundle checksum */
  commit: string;
  sha256: string;
  /** a plain label for where it came from */
  source: string;
  installedAt: string;
  /** every file in addons/<id>/ as installed, with its SHA-256 */
  files: InstalledFile[];
};
export type AddonList = { version: 1; addons: InstalledAddon[] };

const emptyList = (): AddonList => ({ version: 1, addons: [] });

/** A refusal whose message is plain words, safe to show the owner as it is (every other error is logged, and the owner
 *  sees a fixed sentence). */
export class PlainRefusal extends Error {}

/** Leftovers of a switch (server/catalog-txn.ts): hidden folders and files beside what was switched. Never staged. */
export const SWAP_PREFIX = ".catalog-swap-";

/** `rel` (a/b/c) under the folder `base`, followed one part at a time from base's resolved path: no part may be a link,
 *  and every part but the last has to be a folder. A missing part is fine (the rest is returned as it would be). */
export function safeJoin(base: string, rel: string): string {
  const parts = rel.split("/");
  if (!rel || isAbsolute(rel) || rel.includes("\\") || rel.includes("\0") || parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`"${rel}" isn't a path inside the OS's folder.`);
  }
  let cur = realpathSync(base);
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i]);
    let st;
    try { st = lstatSync(cur); } catch (e: any) {
      if (e?.code === "ENOENT") return join(cur, ...parts.slice(i + 1));
      throw e;
    }
    if (st.isSymbolicLink()) throw new PlainRefusal("A folder or file add-on changes go through is a link to somewhere else, so nothing was changed.");
    if (i < parts.length - 1 && !st.isDirectory()) throw new PlainRefusal("A folder add-on changes go through isn't a folder, so nothing was changed.");
  }
  return cur;
}

const myUid = (): number | null => (typeof process.getuid === "function" ? process.getuid() : null);

/** The private folder `rel` (one name or more: "catalog-addons/stage") under `anchor`, a folder the caller trusts (the
 *  OS's data folder, the user's home): followed one name at a time from it, with no link resolved away on the way.
 *  Each is made if missing (mode 700), and refused unless it's a real folder (not a link) owned by this user; the
 *  anchor and every folder above the last may not be writable by anyone else, this user's own group included (never a
 *  shared folder like /tmp). The last one is closed to its owner (700) if it's more open. Returns its path. */
export function ensurePrivateDir(anchor: string, rel: string): string {
  const parts = rel.split("/");
  if (!rel || isAbsolute(rel) || parts.some((p) => !p || p === "." || p === ".." || p.includes("\\") || p.includes("\0"))) throw new Error("Not a folder name.");
  const uid = myUid();
  const refuse = (): never => { throw new PlainRefusal("The folder add-on checks are made in isn't private to this OS, so nothing was changed."); };
  let cur = "";
  try { cur = realpathSync(anchor); } catch { refuse(); }
  const top = statSync(cur);
  if (!top.isDirectory() || (uid !== null && top.uid !== uid) || (top.mode & 0o022) !== 0) refuse();
  parts.forEach((name, i) => {
    cur = join(cur, name);
    try { mkdirSync(cur, { mode: 0o700 }); } catch (e: any) { if (e?.code !== "EEXIST") throw e; }
    const st = lstatSync(cur);
    if (st.isSymbolicLink() || !st.isDirectory() || (uid !== null && st.uid !== uid)) refuse();
    if (i < parts.length - 1) { if ((st.mode & 0o022) !== 0) refuse(); }
    else if ((st.mode & 0o077) !== 0) chmodSync(cur, 0o700);
  });
  return cur;
}

/** Is `p` the folder `base` or inside it (both already resolved)? */
export function within(base: string, p: string): boolean {
  return p === base || p.startsWith(base.endsWith(sep) ? base : base + sep);
}

function safeRel(rel: unknown): rel is string {
  if (typeof rel !== "string" || !rel || rel.length > 240 || rel.includes("\0") || rel.includes("\\") || rel.startsWith("/")) return false;
  return rel.split("/").every((seg) => !!seg && seg !== "." && seg !== ".." && /^[\w .()@+-]+$/.test(seg));
}

export const listPath = (root: string) => join(root, "addons", LIST_NAME);

/** The durable list. Missing: empty. Unreadable JSON, or any entry that doesn't hold together (an id, a name, a version,
 *  the commit and checksum it was pinned to, where it came from, when, and every file with its SHA-256), throws: one
 *  is never quietly left out, so an update or a change can't go ahead without an add-on it should keep. */
export function readAddonList(root: string): AddonList {
  const file = safeJoin(root, `addons/${LIST_NAME}`);
  if (!existsSync(file)) return emptyList();
  const st = lstatSync(file);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error("The installed add-ons list isn't a plain file.");
  const raw = JSON.parse(readFileSync(file, "utf8"));
  if (!raw || typeof raw !== "object" || raw.version !== 1 || !Array.isArray(raw.addons)) throw new Error("The installed add-ons list isn't in a shape this OS reads.");
  const out = emptyList();
  const seen = new Set<string>();
  const bad = (): never => { throw new Error("The installed add-ons list has an entry this OS can't read."); };
  for (const a of raw.addons) {
    if (!a || typeof a !== "object" || typeof a.id !== "string" || !ADDON_ID_RE.test(a.id) || seen.has(a.id)) bad();
    if (typeof a.name !== "string" || !a.name.trim() || typeof a.version !== "string" || typeof a.source !== "string" || typeof a.installedAt !== "string") bad();
    if (typeof a.commit !== "string" || !COMMIT_RE.test(a.commit) || typeof a.sha256 !== "string" || !SHA256_RE.test(a.sha256)) bad();
    if (!Array.isArray(a.files) || !a.files.length || !a.files.every((f: any) => f && safeRel(f.path) && typeof f.sha256 === "string" && SHA256_RE.test(f.sha256))) bad();
    if (new Set(a.files.map((f: any) => f.path)).size !== a.files.length) bad();
    seen.add(a.id);
    out.addons.push({
      id: a.id,
      name: a.name.trim().slice(0, 60),
      version: a.version.slice(0, 32),
      commit: a.commit,
      sha256: a.sha256,
      source: a.source.slice(0, 120),
      installedAt: a.installedAt,
      files: a.files.map((f: any) => ({ path: f.path, sha256: f.sha256 })),
    });
  }
  return out;
}

/** The list, or an empty one when it can't be read (for status lines; the updater treats unreadable as "no list"). */
export function readAddonListQuiet(root: string): AddonList {
  try { return readAddonList(root); } catch { return emptyList(); }
}

export function serializeAddonList(list: AddonList): string {
  const addons = [...list.addons].sort((a, b) => a.id.localeCompare(b.id));
  return JSON.stringify({ version: 1, addons }, null, 2) + "\n";
}

/** Write `list` as `file`, whole (a temporary file beside it, then a rename). */
export function writeAddonListFile(file: string, list: AddonList): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, serializeAddonList(list), { mode: 0o644 });
  renameSync(tmp, file);
}

const sha256Hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Every file under `dir` (dot files too) with its SHA-256, sorted by path. Refuses links and anything that isn't a
 *  plain file or folder. */
export function hashFolder(dir: string): InstalledFile[] {
  const out: InstalledFile[] = [];
  const walk = (cur: string, rel: string) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, entry.name);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) throw new Error(`"${r}" is a link, which add-ons may not have.`);
      if (st.isDirectory()) walk(p, r);
      else if (st.isFile()) out.push({ path: r, sha256: sha256Hex(readFileSync(p)) });
      else throw new Error(`"${r}" isn't a plain file.`);
    }
  };
  walk(dir, "");
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export type AddonProblem = { id: string; name: string; problem: string };

/** Is every listed add-on still there with exactly the files it was installed with? Plain-English problems. */
export function checkInstalled(root: string, list: AddonList = readAddonListQuiet(root)): AddonProblem[] {
  const problems: AddonProblem[] = [];
  for (const a of list.addons) {
    let dir: string;
    try { dir = safeJoin(root, `addons/${a.id}`); } catch {
      problems.push({ id: a.id, name: a.name, problem: `${a.name}'s folder was replaced with something else.` });
      continue;
    }
    let st;
    try { st = lstatSync(dir); } catch { st = null; }
    if (!st) { problems.push({ id: a.id, name: a.name, problem: `${a.name}'s files are missing from this OS.` }); continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) { problems.push({ id: a.id, name: a.name, problem: `${a.name}'s folder was replaced with something else.` }); continue; }
    let now: InstalledFile[];
    try { now = hashFolder(dir); } catch { problems.push({ id: a.id, name: a.name, problem: `${a.name}'s folder holds something an add-on may not have.` }); continue; }
    const want = new Map(a.files.map((f) => [f.path, f.sha256]));
    const have = new Map(now.map((f) => [f.path, f.sha256]));
    const changed = [...want].some(([p, h]) => have.get(p) !== h) || [...have.keys()].some((p) => !want.has(p));
    if (changed) problems.push({ id: a.id, name: a.name, problem: `${a.name}'s files were changed after it was installed.` });
  }
  return problems;
}

/** What the four lists hold beyond what's committed: "none" (no catalog add-ons are installed), "wiring" (they differ
 *  from the committed ones only by the catalog add-ons' own lines, or not at all), or "other" (someone's own edits).
 *  `committed` is each list's committed text, by name (git show HEAD:addons/<name>). */
export function listChanges(root: string, committed: Record<string, string>): "none" | "wiring" | "other" {
  let list: AddonList;
  try { list = readAddonList(root); } catch { return "other"; }
  if (!list.addons.length) return "none";
  const catalogIds = new Set(list.addons.map((a) => a.id));
  let plan;
  try { plan = planAddons(root, { baseTexts: committed }); } catch { return "other"; }
  const addonsDir = join(root, "addons");
  for (const name of LIST_FILES) {
    let current = "";
    try { current = readFileSync(join(addonsDir, name), "utf8"); } catch { return "other"; }
    if (current !== committed[name] && current !== plan.files[name]) return "other";
  }
  // the lines the plan adds to the committed lists may only be the catalog add-ons' own
  const committedText = LIST_FILES.map((n) => committed[n] ?? "").join("\n");
  for (const m of plan.manifests) {
    if (committedText.includes(`"./${m.id}/`)) continue;
    if (!catalogIds.has(m.id)) return "other";
  }
  return "wiring";
}

/** Each list's committed text in the git clone at `root` (HEAD), or null if one can't be read. */
export function committedLists(root: string, ref = "HEAD"): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const name of LIST_FILES) {
    try {
      out[name] = execFileSync("git", ["--no-optional-locks", "show", `${ref}:addons/${name}`], {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
        env: childEnv({ extra: { GIT_TERMINAL_PROMPT: "0" } }),
      });
    } catch {
      return null;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------
// Staged copies

/** Top-level names never copied into a staged copy (node_modules is linked instead). */
const STAGE_SKIP = new Set(["node_modules", ".git", "data", ".artifacts", ".vite-flip-cache", ".catalog-stage", ".bwos-change.lock", ".bwos-change.lock-journal", ".bwos-catalog-pending"]);

/** A new, empty staging folder (mode 700) inside the private folder `rel` under `anchor` (ensurePrivateDir: made if
 *  missing, refused if anything on the way is shared, a link, or someone else's). */
export function makeStageDir(anchor: string, rel: string, label: string): string {
  const realParent = ensurePrivateDir(anchor, rel);
  const safeLabel = label.replace(/[^a-z0-9-]/gi, "").slice(0, 40) || "stage";
  const dir = join(realParent, `${safeLabel}-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

/** Add-on folders in addons/ that are links to somewhere else: a staged copy can't hold them, so a change is refused
 *  (rather than checked without them and switched in with their lines quietly dropped). */
export function linkedAddonFolders(root: string): string[] {
  const dir = safeJoin(root, "addons");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isSymbolicLink()).map((e) => e.name).sort();
}

function refuseLinkedAddons(root: string): void {
  const linked = linkedAddonFolders(root);
  if (linked.length) {
    throw new PlainRefusal(`Your OS has an add-on folder that's a link to somewhere else (${linked.slice(0, 3).join(", ")}), so add-on changes can't be checked safely. Nothing was changed. Ask your agent to make it a plain folder.`);
  }
}

/** Copy the OS's code at `root` into the empty staging folder `stage`: everything but node_modules (linked), git, data,
 *  built interfaces, caches and the staging parent itself. Links are never copied or followed. */
export function copyCodeIntoStage(root: string, stage: string): void {
  const realRoot = realpathSync(root);
  const realStage = realpathSync(stage);
  refuseLinkedAddons(realRoot);
  for (const entry of readdirSync(realRoot, { withFileTypes: true })) {
    const name = entry.name;
    if (STAGE_SKIP.has(name) || name === "dist" || name.startsWith("dist.") || name.startsWith(SWAP_PREFIX)) continue;
    const src = join(realRoot, name);
    if (within(src, realStage)) continue; // the staging folder lives inside this one (data kept in the code folder)
    if (entry.isSymbolicLink()) continue;
    cpSync(src, join(realStage, name), {
      recursive: true,
      errorOnExist: true,
      force: false,
      verbatimSymlinks: true,
      filter: (from) => {
        if (within(realStage, from)) return false;
        if (from.includes(`${sep}node_modules${sep}`) || from.endsWith(`${sep}node_modules`)) return false;
        if (from.endsWith(`${sep}flip-evidence`)) return false;
        if (basename(from).startsWith(SWAP_PREFIX)) return false;
        try { return !lstatSync(from).isSymbolicLink(); } catch { return false; }
      },
    });
  }
  linkModules(realRoot, realStage);
}

/** Put a core release (`ref`: a commit or tree in the clone at `root`) into the empty staging folder, plus the catalog
 *  add-ons and their list from the running code (they aren't in git). A release with a link anywhere in it (addons/,
 *  an add-on list, anything) is refused, and so is an installed add-on whose folder holds one: never trimmed quietly,
 *  so what's checked is what would go live. */
export function exportGitIntoStage(root: string, ref: string, stage: string): void {
  if (!/^[0-9A-Za-z._/@^{}~-]{1,200}$/.test(ref) || ref.startsWith("-")) throw new Error("That isn't a release this OS can check.");
  const realStage = realpathSync(stage);
  const tar = join(realStage, ".release.tar");
  execFileSync("git", ["--no-optional-locks", "archive", "--format=tar", "-o", tar, ref], {
    cwd: root, stdio: ["ignore", "ignore", "pipe"], timeout: 120_000, env: childEnv({ extra: { GIT_TERMINAL_PROMPT: "0" } }),
  });
  execFileSync("tar", ["-xf", tar, "-C", realStage], { stdio: ["ignore", "ignore", "pipe"], timeout: 120_000, env: childEnv() });
  rmSync(tar, { force: true });
  // a release with a link in it is refused: what's checked has to be what would go live
  const walk = (cur: string) => {
    for (const e of readdirSync(cur, { withFileTypes: true })) {
      const p = join(cur, e.name);
      if (e.isSymbolicLink()) throw new PlainRefusal("The update has a link in it where only plain files may be, so it can't be checked safely.");
      if (e.isDirectory()) walk(p);
    }
  };
  walk(realStage);
  const list = readAddonList(root);
  refuseLinkedAddons(root);
  mkdirSync(join(realStage, "addons"), { recursive: true });
  for (const a of list.addons) {
    const from = safeJoin(root, `addons/${a.id}`);
    const to = safeJoin(realStage, `addons/${a.id}`);
    // the release ships an add-on of its own with this name: never overwritten here (preflight names it first)
    if (existsSync(to)) throw new PlainRefusal(`The update includes its own add-on named like your add-on ${a.name}.`);
    if (!existsSync(from)) throw new PlainRefusal(`${a.name}'s files are missing from this OS.`);
    try { hashFolder(from); } catch { throw new PlainRefusal(`${a.name}'s folder holds a link or something that isn't a plain file, so the update can't be checked with it.`); }
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  }
  if (list.addons.length) writeAddonListFile(listPath(realStage), list);
}

/** The add-on folder names a core release (a commit or tree in the clone at `root`) ships in addons/. */
export function releaseAddonNames(root: string, ref: string): string[] {
  if (!/^[0-9A-Za-z._/@^{}~-]{1,200}$/.test(ref) || ref.startsWith("-")) throw new Error("That isn't a release this OS can check.");
  const out = execFileSync("git", ["--no-optional-locks", "ls-tree", "--name-only", ref, "addons/"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    env: childEnv({ extra: { GIT_TERMINAL_PROMPT: "0" } }),
  });
  return out.split("\n").map((l) => l.trim().replace(/^addons\//, "")).filter(Boolean);
}

/** The add-on lists with changes staged in git's index (someone's work, even if the files on disk are only wiring). */
export function stagedListEdits(root: string): string[] {
  const out = execFileSync("git", ["--no-optional-locks", "diff", "--cached", "--name-only", "--", ...LIST_FILES.map((f) => `addons/${f}`)], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 30_000, env: childEnv({ extra: { GIT_TERMINAL_PROMPT: "0" } }),
  });
  return out.split("\n").map((l) => l.trim()).filter(Boolean);
}

/** node_modules in the staged copy is a link to the running code's own (read-only use: the build's cache is pointed
 *  into the staged copy). */
export function linkModules(root: string, stage: string): void {
  const mods = join(root, "node_modules");
  const target = join(stage, "node_modules");
  if (!existsSync(mods) || existsSync(target)) return;
  symlinkSync(mods, target, "dir");
}

/** Replace (or add) add-on `id` in the staged copy with exactly `files`, written only inside addons/<id>/ there. */
export function putAddonInStage(stage: string, id: string, files: ReadonlyMap<string, Buffer>): void {
  if (!ADDON_ID_RE.test(id)) throw new Error("That add-on name isn't allowed.");
  const realStage = realpathSync(stage);
  const addonsDir = join(realStage, "addons");
  mkdirSync(addonsDir, { recursive: true });
  if (lstatSync(addonsDir).isSymbolicLink() || realpathSync(addonsDir) !== addonsDir) throw new Error("The staged add-ons folder isn't a plain folder.");
  const dir = join(addonsDir, id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { mode: 0o755 });
  for (const [rel, bytes] of files) {
    if (!safeRel(rel)) throw new Error(`"${rel}" isn't a file name an add-on may use.`);
    const dest = resolve(dir, rel);
    if (!within(dir, dest) || dest === dir) throw new Error(`"${rel}" would land outside the add-on's own folder.`);
    let cur = dir;
    for (const seg of relative(dir, dirname(dest)).split(sep).filter(Boolean)) {
      cur = join(cur, seg);
      if (existsSync(cur)) {
        const st = lstatSync(cur);
        if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`"${rel}" would go through something that isn't a folder.`);
      } else mkdirSync(cur, { mode: 0o755 });
    }
    writeFileSync(dest, bytes, { mode: 0o644, flag: "wx" });
  }
  writeFileSync(join(dir, ".gitignore"), FOLDER_GITIGNORE, { mode: 0o644, flag: "wx" });
}

/** Take add-on `id` out of the staged copy. */
export function dropAddonFromStage(stage: string, id: string): void {
  if (!ADDON_ID_RE.test(id)) throw new Error("That add-on name isn't allowed.");
  const dir = join(realpathSync(stage), "addons", id);
  rmSync(dir, { recursive: true, force: true });
}

/** Remake the staged copy's four lists from its add-ons (scripts/sync-addons.mjs). */
export function wireStage(stage: string): void {
  try {
    syncAddons(stage, { strict: true });
  } catch (e: any) {
    if (e?.orphan) throw new PlainRefusal(`Your OS has an add-on (${String(e.orphan).slice(0, 40)}) wired in by hand whose files aren't in its folder, so add-on changes can't be checked safely. Nothing was changed.`);
    if (e?.unsupported) throw new PlainRefusal("Your OS's add-on lists have a line added by hand that can't be kept safely through an add-on change, so nothing was changed. Ask your agent to tidy the add-on lists.");
    if (e?.linked) throw new PlainRefusal("A folder or file add-on changes go through is a link to somewhere else, so nothing was changed.");
    throw e;
  }
}

/** The list entry for add-on `id` as it sits in the staged copy. */
export function listEntryFromStage(stage: string, id: string, meta: Omit<InstalledAddon, "id" | "files" | "name" | "version">): InstalledAddon {
  const dir = join(realpathSync(stage), "addons", id);
  const manifest = readAddonManifest(join(realpathSync(stage), "addons"), id);
  if (!manifest) throw new Error("The add-on has no addon.json.");
  return { id, name: manifest.name.slice(0, 60), version: manifest.version.slice(0, 32), ...meta, files: hashFolder(dir) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Checks in the staged copy

export type StepName = "typecheck" | "build" | "smoke";
export type CheckFailure = { ok: false; step: StepName; addon: string | null; timedOut: boolean };
/** A switch an add-on brings (its addon.ts `features`: id, default, parent, place), as the smoke check reported it. */
export type AddonSwitch = { id: string; default: boolean; needs?: string; locked?: boolean; after?: string };
/** `switches`: what the staged add-ons bring, when the smoke check ran and said (each well-formed, or none at all). */
export type CheckResult = { ok: true; switches?: AddonSwitch[] } | CheckFailure;

const SWITCH_ID_RE = /^[a-z][A-Za-z0-9]{0,39}$/;

/** The switches a smoke check's output reports (its last "switches=" line), only when every one is well-formed. */
export function reportedSwitches(stdout: string): AddonSwitch[] | undefined {
  const line = stdout.split("\n").filter((l) => l.startsWith("switches=")).at(-1);
  if (!line) return undefined;
  let v: unknown;
  try { v = JSON.parse(line.slice("switches=".length)); } catch { return undefined; }
  if (!Array.isArray(v) || v.length > 200) return undefined;
  const out: AddonSwitch[] = [];
  for (const f of v) {
    if (!f || typeof f !== "object" || typeof f.id !== "string" || !SWITCH_ID_RE.test(f.id) || typeof f.default !== "boolean") return undefined;
    for (const k of ["needs", "after"] as const) if (f[k] !== undefined && (typeof f[k] !== "string" || !SWITCH_ID_RE.test(f[k]))) return undefined;
    if (f.locked !== undefined && typeof f.locked !== "boolean") return undefined;
    out.push({ id: f.id, default: f.default, ...(f.needs ? { needs: f.needs } : {}), ...(f.locked ? { locked: true } : {}), ...(f.after ? { after: f.after } : {}) });
  }
  return out;
}
type Command = { cmd: string; args: string[] };

export type CheckOptions = {
  steps: readonly StepName[];
  /** catalog add-ons that should load (a failure in one of their files is put down to it) */
  present: readonly string[];
  /** add-ons that must not be wired any more (a removal) */
  absent?: readonly string[];
  /** server/catalog-cli.ts of the running code (the smoke test's loader) */
  cli: string;
  /** stand-in commands (tests) */
  commands?: Partial<Record<StepName, Command>>;
  timeoutsMs?: Partial<Record<StepName, number>>;
  /** an operator's line for the server log or the update log (never shown to the owner) */
  log?: (line: string) => void;
};

const TIMEOUTS: Record<StepName, number> = { typecheck: 300_000, build: 600_000, smoke: 90_000 };

function tool(stage: string, name: "tsc" | "vite", args: string[]): Command {
  const bin = join(stage, "node_modules", ".bin", name);
  return existsSync(bin) ? { cmd: bin, args } : { cmd: "npx", args: [name, ...args] };
}

function run(c: Command, cwd: string, env: Record<string, string>, timeoutMs: number): Promise<{ code: number | null; out: string; stdout: string; timedOut: boolean }> {
  return new Promise((resolvePromise) => {
    let out = "";
    let stdout = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(c.cmd, c.args, { cwd, env: childEnv({ groups: ["npm"], extra: env }), stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolvePromise({ code: null, out: "", stdout: "", timedOut: false });
      return;
    }
    const take = (d: Buffer) => { if (out.length < MAX_OUTPUT) out += d.toString("utf8"); };
    child.stdout?.on("data", (d: Buffer) => { take(d); if (stdout.length < MAX_OUTPUT) stdout += d.toString("utf8"); });
    child.stderr?.on("data", take);
    const t = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", () => { clearTimeout(t); resolvePromise({ code: null, out, stdout, timedOut }); });
    child.on("close", (code) => { clearTimeout(t); resolvePromise({ code, out, stdout, timedOut }); });
  });
}

/** Which of `ids` a check's output points at (a path under addons/<id>/), if any. */
export function blame(out: string, ids: readonly string[]): string | null {
  for (const id of ids) {
    const re = new RegExp(`(^|[\\s/("'])addons/${id.replace(/-/g, "\\-")}/`, "m");
    if (re.test(out)) return id;
  }
  return null;
}

/** The throwaway config, data and home the smoke test loads add-ons with (inside the staged copy). */
function smokeEnv(stage: string): Record<string, string> {
  const box = join(stage, ".smoke");
  const home = join(box, "home");
  mkdirSync(join(home, ".hermes"), { recursive: true, mode: 0o700 });
  mkdirSync(join(box, "data"), { recursive: true, mode: 0o700 });
  const config = join(box, "config.json");
  const library = join(box, "library");
  mkdirSync(join(library, "Inbox"), { recursive: true, mode: 0o700 });
  // every block the core's config.ts reads without a default, pointed into the throwaway folder (no real address)
  writeFileSync(config, JSON.stringify({
    host: "127.0.0.1", port: 9, auth: { token: "" }, terminals: false, workspaces: [],
    mira: { exec: "local", ssh: "", missionControl: "http://127.0.0.1:9", financeOS: "" },
    library: { root: library, inboxes: [], projects: [], sources: [] },
    studio: { model: "", maxConcurrent: 1, saveTo: "Inbox/Studio" },
    finance: { db: join(box, "finance.sqlite"), invoiceDir: join(box, "invoices"), invoicePrefix: "INV", quotePrefix: "Q" },
    content: { roots: [], maxUploadGB: 1, digest: { dir: join(box, "digest") } },
    office: { timestampUrl: "off" },
  }) + "\n", { mode: 0o600 });
  return { BWOS_CONFIG: config, BWOS_DATA: join(box, "data"), HOME: home, BWOS_HERMES_HOME: join(home, ".hermes"), BWOS_UNIT: "bwos-catalog-check" };
}

/** Run the checks in the staged copy, in order, stopping at the first that fails. */
export async function checkStage(stage: string, opts: CheckOptions): Promise<CheckResult> {
  const realStage = realpathSync(stage);
  let switches: AddonSwitch[] | undefined;
  for (const step of opts.steps) {
    let command: Command;
    let env: Record<string, string> = {};
    if (opts.commands?.[step]) command = opts.commands[step]!;
    else if (step === "typecheck") command = tool(realStage, "tsc", ["--noEmit", "-p", "."]);
    else if (step === "build") {
      command = tool(realStage, "vite", ["build", "--logLevel", "error", "--outDir", "dist", "--emptyOutDir"]);
      env = { BWOS_VITE_CACHE_DIR: join(realStage, ".vite-cache") };
    } else {
      command = {
        cmd: process.execPath,
        args: [opts.cli, "smoke", "--stage", realStage, "--present", opts.present.join(","), "--absent", (opts.absent ?? []).join(",")],
      };
      env = smokeEnv(realStage);
    }
    const r = await run(command, realStage, env, opts.timeoutsMs?.[step] ?? TIMEOUTS[step]);
    if (r.code === 0) {
      if (step === "smoke") switches = reportedSwitches(r.stdout);
      continue;
    }
    let addon: string | null = null;
    if (step === "smoke") addon = /^addon=([a-z][a-z0-9-]*)$/m.exec(r.out)?.[1] ?? null;
    else addon = blame(r.out, opts.present);
    if (addon && !opts.present.includes(addon) && !(opts.absent ?? []).includes(addon)) addon = null;
    opts.log?.(`catalog check: ${step} didn't pass${addon ? ` (${addon})` : ""}${r.timedOut ? " (ran out of time)" : ""}: ${tail(r.out)}`);
    return { ok: false, step, addon, timedOut: r.timedOut };
  }
  return { ok: true, ...(switches ? { switches } : {}) };
}

/** The last bit of a check's output, one line, control characters out (for the operator's log only). */
function tail(out: string): string {
  return out.replace(/[\x00-\x08\x0b-\x1f\x7f]+/g, " ").split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | ").slice(0, 1200);
}

/** Remove a staging folder, quietly. */
export function removeStage(stage: string | null): void {
  if (!stage) return;
  try { rmSync(stage, { recursive: true, force: true }); } catch {}
}
