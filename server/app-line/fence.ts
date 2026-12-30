// The fence: the ONE place that decides whether a path under an area's folder may be shown to a phone or opened from
// one. Every listing, the phone's search, every file reference and every read of a file goes through it:
//   fence.see(path)      is this entry of a folder shown (a listing, a search, a walk)
//   fence.file(path)     may this file be offered (a file reference is made from the answer)
//   fence.open(at)       open it to read, checked on the open descriptor
// All three apply `may` below, so a listing and a download can never disagree. What is refused:
//   · anything outside the folders the OS itself lists for that area (`rootOf`)
//   · a name that starts with a dot, and a name the OS's own Files never lists
//   · key, sign-in, token and database files (../blocked.ts)
//   · the OS's own data and settings, and the folders the phone line itself writes
//   · Finance's documents wherever they are kept, and schedule run files (a Hermes home's cron folder)
//   · anything in a notes vault: a folder that marks itself as one (`.obsidian`), or any folder above it that does
//   · anything reached through a link, and a file with a second name (a hard link)
//   · for Files, Projects and Content: anything inside the Library, which has its own area and switch
import type { BigIntStats } from "node:fs";
import { readlink, type FileHandle } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { blocked } from "../blocked.ts";
import { config, DATA, HERMES_HOME } from "../config.ts";
import { assertPublicIdentity, assertWorkspacePathPublic, listedName } from "../files.ts";
import { lineFolder } from "../linked.ts";
import { lstat, openNoFollow, realpath, ShareAway, stat, unlessAway } from "../share-fs.ts";

/** Where a file a phone is offered may live: the Library, a project's folder, a Files workspace, a Content folder. */
export type Home = "library" | "projects" | "files" | "content";
/** One thing in a folder as a phone may see it. `id` names the file itself (it changes when the file is replaced). */
export type Seen = { dir: boolean; size: number; changed: number; id: string; version: string };
/** A file open for reading. `version` changes when the file is replaced or written to. */
export type Opened = { handle: FileHandle; at: string; size: number; id: string; version: string };

const within = (path: string, root: string) => path === root || path.startsWith(root === "/" ? root : root + sep);
const shownName = (name: string) => !!name && !name.startsWith(".") && !/[/\\\0]/.test(name) && listedName(name);
// A newly created file can reuse the old inode. On a filesystem without creation times, use its change time.
export const fileIdentity = (info: BigIntStats) => `${info.dev}:${info.ino}:${info.birthtimeNs || info.ctimeNs}`;
export const fileVersion = (info: BigIntStats, id: string) => `${id}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
const real = (path: string) => realpath(path).catch((e) => { if (e instanceof ShareAway) throw e; return resolve(path); });

/** The folder a path is offered from, by the area it is offered in: only a folder the OS's config lists for that
 *  area, never one a page names itself. Null when the path is in none of them. */
export function rootOf(path: string, home: Home): string | null {
  const at = resolve(path), under = (root: string) => at.startsWith(resolve(root) + sep);
  if (home === "library") return under(config.library.root) ? resolve(config.library.root) : null;
  if (home === "files") return config.workspaces.map((space) => resolve(space.path)).find(under) ?? null;
  if (home === "content") return config.content.roots.map((root) => resolve(root.path)).find(under) ?? null;
  const root = config.projects.roots.find((found) => under(found.path));
  const [folder, ...inside] = root ? relative(resolve(root.path), at).split(sep) : [];
  return root && inside.length && !folder.startsWith(".") && !root.exclude.some((name) => name.toLowerCase() === folder.toLowerCase()) ? resolve(root.path, folder) : null;
}
// is `root` one of the folders the OS lists for that area (a project's own folder, for Projects)
const isRoot = (root: string, home: Home) => rootOf(join(root, "x"), home) === root;

// ---- the private places: read from the config, with where each really is (kept for ten seconds) ----

type Private = { dirs: string[]; files: Set<string>; homes: string[]; library: string };
let known: { at: number; found: Promise<Private> } | null = null;
function privatePlaces() {
  if (known && Date.now() - known.at < 10_000) return known.found;
  const both = async (paths: (string | undefined)[]) => [...new Set((await Promise.all(paths.filter((path): path is string => !!path).map(async (path) => [resolve(path), await real(path)]))).flat())];
  const finance = config.finance;
  const found = (async (): Promise<Private> => ({
    // the OS's data; Finance's invoices, quotes and the folders it reads them from; the digest a scheduled job writes
    dirs: await both([DATA, finance.invoiceDir, finance.quoteDir, finance.legacyDocDir, ...finance.invoiceScanDirs, config.content.digest.dir]),
    files: new Set(await both([finance.db, finance.documentStudio])), // (the database is refused as a database file too)
    homes: await both([HERMES_HOME]),
    library: await real(config.library.root),
  }))();
  known = { at: Date.now(), found };
  found.catch(() => { if (known?.found === found) known = null; }); // where they are couldn't be asked: asked again next time
  return found;
}
// a schedule's run files and its jobs: <a Hermes home>/cron and <a Hermes home>/profiles/<agent>/cron
function runFile(at: string, homes: string[]) {
  return homes.some((home) => {
    if (!within(at, home) || at === home) return false;
    const parts = at.slice(home.length + 1).split(sep);
    return parts[0] === "cron" || (parts[0] === "profiles" && parts[2] === "cron");
  });
}
function isPrivate(at: string, places: Private) {
  try { assertWorkspacePathPublic(at); } catch { return true; } // the OS's own settings and service files
  return lineFolder(at) || places.files.has(at) || places.dirs.some((dir) => within(at, dir)) || runFile(at, places.homes);
}

/** A room can link files outside the catalog, but its links use the same private roots as the catalog. */
export async function roomPathPublic(path: string, at: string) {
  const places = await privatePlaces();
  return !isPrivate(resolve(path), places) && !isPrivate(at, places);
}

// ---- opening without following a link ----

/** A file by its real path, open for reading and checked on the descriptor: a plain file with one name, still at
 *  that path, and not one of the OS's own private files under another name. `also` is the caller's own rule for the
 *  path. Throws when any of it fails; the caller closes `handle`. */
export async function openChecked(at: string, also: (at: string) => boolean | Promise<boolean> = () => true): Promise<Opened> {
  const handle = await openNoFollow(at);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n) throw new Error("Not a plain file with one name.");
    if (process.platform === "linux" && await readlink(`/proc/self/fd/${handle.fd}`) !== at) throw new Error("The file moved while it was opened.");
    assertPublicIdentity(info);
    if (!(await also(at))) throw new Error("This file may not be opened from a phone.");
    const id = fileIdentity(info);
    return { handle, at, size: Number(info.size), id, version: fileVersion(info, id) };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

// ---- the fence around one folder ----

export type Fence = {
  /** The folder as it really is (the configured path may itself be a link, as a Library on a share is). */
  real: string;
  /** One thing by its path under `real`, as a listing shows it. Null when it is not shown. */
  see(at: string): Promise<Seen | null>;
  /** A folder the phone named, part by part from the top, crossing no link. Null when any part is not shown. */
  folder(parts: string[]): Promise<string | null>;
  /** One thing by the path a page holds (under the folder as the config names it): where it really is and what it
   *  is, or null when it is not shown. Every folder on the way is looked at, so no link is crossed. */
  find(path: string): Promise<(Seen & { at: string }) | null>;
  /** The same for a file a page wants to offer: null for a folder too. */
  file(path: string): Promise<(Seen & { at: string }) | null>;
  /** Opens a file `file` or `see` answered, checked again on the open descriptor. Throws when it may not be read. */
  open(at: string): Promise<Opened>;
};

/** The fence around one of an area's folders. Null when that folder is not one the OS lists for the area, cannot be
 *  reached, or is itself a place a phone is never shown. One fence serves one request: what it learns about folders
 *  along the way is kept only as long as it is. */
export async function fenceOf(root: string, home: Home): Promise<Fence | null> {
  const named = resolve(root);
  if (!isRoot(named, home)) return null;
  const top = await realpath(named).catch(unlessAway(null)), places = await privatePlaces();
  if (!top) return null;

  const vaults = new Map<string, Promise<boolean>>();
  // is this folder a notes vault, or inside one (a marker in it, or in any folder above it, up to the top of the disk)
  const inVault = (dir: string): Promise<boolean> => {
    let found = vaults.get(dir);
    if (!found) {
      found = stat(join(dir, ".obsidian")).then(() => true, (e) => { if (e instanceof ShareAway) throw e; return dirname(dir) === dir ? false : inVault(dirname(dir)); });
      vaults.set(dir, found);
    }
    return found;
  };
  /** THE decision, for a path that is already where the thing really is. */
  async function may(at: string, dir: boolean): Promise<boolean> {
    if (!within(at, top!)) return false;
    const parts = at === top ? [] : at.slice(top!.length + 1).split(sep);
    if (!parts.every(shownName)) return false;
    if (blocked(dir ? at + "/x" : at) || isPrivate(at, places)) return false;
    if (home !== "library" && within(at, places.library)) return false;
    return !(await inVault(dir ? at : dirname(at)));
  }
  if (!(await may(top, true))) return null;

  const seen = new Map<string, Promise<Seen | null>>();
  const see = (at: string): Promise<Seen | null> => {
    let found = seen.get(at);
    if (!found) {
      found = lstat(at, { bigint: true }).then(async (info) => {
        const dir = info.isDirectory();
        // a link is never shown, whatever it leads to; nor a file that has a second name somewhere
        if ((!dir && !info.isFile()) || (!dir && info.nlink !== 1n) || !(await may(at, dir))) return null;
        const id = fileIdentity(info);
        return { dir, size: Number(info.size), changed: Number(info.mtimeMs), id, version: fileVersion(info, id) };
      }, unlessAway(null)); // (a share that doesn't answer is an error, not a file that isn't shown: nothing is dropped from a list for it)
      seen.set(at, found);
    }
    return found;
  };
  async function folder(parts: string[]) {
    let at = top!;
    for (const part of parts) {
      if (!shownName(part) || part === "..") return null;
      at = join(at, part);
      if (!(await see(at))?.dir) return null;
    }
    return at;
  }
  async function find(path: string) {
    // (a page may hold the path either way: under the folder as the config names it, or where that really is)
    const given = resolve(path), rel = relative(within(given, named) ? named : top!, given);
    if (!rel || rel.startsWith("..") || rel.startsWith(sep)) return null;
    const parts = rel.split(sep), dir = await folder(parts.slice(0, -1));
    if (!dir || !shownName(parts.at(-1)!)) return null;
    const at = join(dir, parts.at(-1)!), found = await see(at);
    return found && { ...found, at };
  }
  return {
    real: top, see, folder, find,
    async file(path) { const found = await find(path); return found && !found.dir ? found : null; },
    open: (at) => openChecked(at, (opened) => may(opened, false)),
  };
}
