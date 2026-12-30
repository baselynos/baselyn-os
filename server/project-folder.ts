// A project's exact folder, opened once with no link followed, for writing a file the OS keeps there (Where we left
// off.md, server/project-note.ts; Posted.md, server/project-shelf.ts). On Linux the root is opened part by part from "/"
// following no link (server/files.ts openFolderNoFollow), then the folder name relative to it, refusing a link there too,
// and the open folder is checked to be a folder and exactly <root>/<folder>; what's read or written in it goes relative
// to that open folder (/proc/self/fd/<fd>/<name>), so a folder swapped for a link after the check can't send it
// elsewhere. macOS (development only) checks the folder isn't a link and goes by its absolute path.
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { openFolderNoFollow } from "./files.ts";
import type { Project } from "./projects.ts";

export type Folder = { real: string; at: (name: string) => string };
const O_PATH = 0o10000000;
const linked = () => Object.assign(new Error("The project's folder is a link, so its note isn't opened or written here."), { plain: true });
export function inFolder<T>(p: Project, fn: (f: Folder) => T): T {
  const name = p.folder;
  if (!name || name !== basename(name) || name === "." || name === ".." || name.includes("\0") || p.path !== join(p.root, name)) throw linked();
  const root = realpathSync.native(p.root), real = join(root, name);
  if (process.platform !== "linux") {
    if (!lstatSync(real).isDirectory()) throw linked();
    return fn({ real, at: (n) => join(real, n) });
  }
  const top = openFolderNoFollow(root);
  try {
    let fd: number;
    try { fd = openSync(`/proc/self/fd/${top}/${name}`, O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
    catch (e: any) { if (e?.code === "ELOOP" || e?.code === "ENOTDIR") throw linked(); throw e; }
    try {
      // (O_PATH with O_NOFOLLOW can hand back the link itself: it has to be a folder, at exactly that path)
      if (!fstatSync(fd).isDirectory() || readlinkSync(`/proc/self/fd/${fd}`) !== real) throw linked();
      return fn({ real, at: (n) => `/proc/self/fd/${fd}/${n}` });
    } finally { closeSync(fd); }
  } finally { closeSync(top); }
}
