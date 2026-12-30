// A private folder of the OS's own files: one folder (mode 700) whose files (mode 600) only the module that owns it
// reads and writes. Channels keep everything here (server/channels.ts). Nothing in it follows a link:
//   • the folder is opened by its own name with O_NOFOLLOW and judged by what was opened (a folder, this user's, no
//     group or other bits), then everything in it is reached through that descriptor (Linux: /proc/self/fd/<fd>/<name>,
//     Node has no openat), so swapping the folder's name for a link afterwards changes nothing;
//   • a file is opened with O_NOFOLLOW and judged by its descriptor: a regular file, this user's, one name only (a
//     hard link elsewhere is refused), its mode tightened by descriptor (never chmod by path);
//   • a save writes a new file under a random name made with "wx" (it can't exist, link or not), mode 600, synced, then
//     renamed over the old one: a reader sees the old file or the new one, never half, and a name someone planted as a
//     link is replaced, never written through;
//   • a file that has a second name somewhere else is never replaced or taken away: either would leave that other name
//     holding the old file, outside this folder and no longer one of its files, which is how the OS's file routes know
//     to refuse it (server/files.ts). The save is refused instead, and the file stays as it was;
//   • nothing is written that couldn't be read back: a save past READ_MAX is refused.
// No imports from the rest of the server, so a test can use it directly.
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const TMP = /^\.tmp-[0-9a-f]{16}$/;
/** The most one file here may hold: a bigger one is never read into memory, so a bigger one is never written either. */
export const READ_MAX = 128 * 1024 * 1024;
const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
const me = typeof process.getuid === "function" ? process.getuid() : null;

export type PrivateStore = ReturnType<typeof privateStore>;

/** `beforeRename`: tests only, called with a save's file name right before its new file is renamed into place (a test
 *  stops the process there to leave a save cut off). */
export function privateStore(path: string, o: { beforeRename?: (name: string) => void } = {}) {
  let sizes: Map<string, number> | null = null; // every file here and its size, once looked at (for used())

  /** The folder, opened without following a link at its own name. `make`: made first when it isn't there. Null when it
   *  isn't there and wasn't to be made. */
  function folder(make: boolean) {
    // its parent as it really is (a data folder may sit behind a link of the owner's own); its own name is never followed
    let parent: string;
    try { parent = realpathSync(dirname(path)); }
    catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
      if (!make) return null;
      mkdirSync(dirname(path), { recursive: true });
      parent = realpathSync(dirname(path));
    }
    const real = join(parent, basename(path));
    if (make) { try { mkdirSync(real, { mode: 0o700 }); } catch (e: any) { if (e?.code !== "EEXIST") throw e; } }
    let fd: number;
    try { fd = openSync(real, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
    catch (e: any) { if (e?.code === "ENOENT" && !make) return null; throw e; }
    try {
      const st = fstatSync(fd);
      if (!st.isDirectory()) throw new Error("not a folder");
      if (me !== null && st.uid !== me) throw new Error("not this OS's own folder");
      if (st.mode & 0o077) fchmodSync(fd, st.mode & 0o700); // tightened by descriptor; never loosened
    } catch (e) { closeSync(fd); throw e; }
    // (macOS, development only, has no /proc: the checked path itself)
    const base = process.platform === "linux" ? `/proc/self/fd/${fd}` : real;
    return { fd, at: (name: string) => `${base}/${name}`, close: () => { try { closeSync(fd); } catch {} } };
  }
  const named = (name: string) => { if (!NAME.test(name)) throw new Error("not a file name this folder keeps"); return name; };

  function scan() {
    const out = new Map<string, number>(), d = folder(false);
    if (!d) return out;
    try {
      for (const name of readdirSync(d.at("."))) {
        let st;
        try { st = lstatSync(d.at(name)); } catch { continue; }
        // a save a crash cut off: its half-written file goes (only this process writes here, one save at a time)
        if (TMP.test(name) && st.isFile() && Date.now() - st.mtimeMs > 60_000) { try { unlinkSync(d.at(name)); } catch {} continue; }
        if (!st.isDirectory()) out.set(name, st.size);
      }
    } finally { d.close(); }
    return out;
  }

  /** A plain file at this name that has another name too (a hard link somewhere else). Nothing there, a link, a
   *  folder: false. */
  function linkedElsewhere(at: string) {
    let st;
    try { st = lstatSync(at); } catch (e: any) { if (e?.code === "ENOENT") return false; throw e; }
    return st.isFile() && st.nlink > 1;
  }
  function bytes(name: string): Buffer | null {
    named(name);
    const d = folder(false);
    if (!d) return null;
    try {
      let fd: number;
      try { fd = openSync(d.at(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
      catch (e: any) { if (e?.code === "ENOENT") return null; throw e; }
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || (me !== null && st.uid !== me)) throw new Error(`${name} isn't this OS's own file`);
        if (st.size > READ_MAX) throw new Error(`${name} is too big to be one of these`);
        if (st.mode & 0o077) fchmodSync(fd, st.mode & 0o600);
        return readFileSync(fd);
      } finally { closeSync(fd); }
    } finally { d.close(); }
  }

  // Binary spools never use bytes(): retain the same descriptor and link checks for
  // range reads, image decoding and synced appends, including files larger than READ_MAX.
  function binary(name: string, write: boolean) {
    named(name);
    const d = folder(false);
    if (!d) throw coded("ENOENT", "No private folder");
    try {
      const fd = openSync(d.at(name), (write ? constants.O_RDWR : constants.O_RDONLY) | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || (me !== null && st.uid !== me)) throw coded("EACCES", "Not a private file");
        if (st.mode & 0o077) fchmodSync(fd, st.mode & 0o600);
        return fd;
      } catch (error) { closeSync(fd); throw error; }
    } finally { d.close(); }
  }

  return {
    dir: path,
    names(): string[] {
      const d = folder(false);
      if (!d) return [];
      try { return readdirSync(d.at(".")); }
      finally { d.close(); }
    },
    openRead(name: string) { return binary(name, false); },
    range(name: string, offset: number, length: number) {
      const fd = binary(name, false);
      try {
        const data = Buffer.alloc(length);
        if (readSync(fd, data, 0, length, offset) !== length) throw coded("EIO", "Incomplete file");
        return data;
      } finally { closeSync(fd); }
    },
    extend(name: string, write: (fd: number) => void) {
      const fd = binary(name, true);
      try { write(fd); }
      finally {
        try { (sizes ??= scan()).set(name, fstatSync(fd).size); }
        finally { closeSync(fd); }
      }
    },
    /** A file's bytes, or null when there's no such file. Throws when it's there and isn't this OS's own plain file. */
    bytes,
    /** A file's text, or null when there's no such file. Throws when it's there and isn't this OS's own plain file. */
    read(name: string): string | null {
      return bytes(name)?.toString("utf8") ?? null;
    },
    /** Save a file whole: written beside it under a new random name, then renamed over it. Returns its size in bytes.
     *  Refused (nothing replaced, the new file taken away again) when the file it would replace has a second name
     *  somewhere else, or when it would be too big to read back. */
    write(name: string, data: string | Buffer): number {
      named(name);
      const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
      if (buf.length > READ_MAX) throw coded("EFBIG", `${name} would be too big to read back`);
      const d = folder(true)!, tmp = `.tmp-${randomBytes(8).toString("hex")}`;
      let fd = -1, made = false;
      try {
        fd = openSync(d.at(tmp), "wx", 0o600);
        made = true;
        for (let at = 0; at < buf.length;) at += writeSync(fd, buf, at, buf.length - at);
        fchmodSync(fd, 0o600); // whatever the umask made of it
        fsyncSync(fd);
        closeSync(fd); fd = -1;
        if (linkedElsewhere(d.at(name))) throw coded("EMLINK", `${name} has a second name somewhere else`); // looked at last, right before it would be replaced
        o.beforeRename?.(name);
        renameSync(d.at(tmp), d.at(name));
        made = false;
        try { fsyncSync(d.fd); } catch {} // the rename itself, where the system can
        (sizes ??= scan()).set(name, buf.length);
        return buf.length;
      } finally {
        if (fd >= 0) { try { closeSync(fd); } catch {} }
        if (made) { try { unlinkSync(d.at(tmp)); } catch {} }
        d.close();
      }
    },
    /** Take a file away (no such file: nothing to do). One with a second name somewhere else stays, and this throws. */
    remove(name: string): void {
      named(name);
      const d = folder(false);
      if (!d) return;
      try {
        if (linkedElsewhere(d.at(name))) throw coded("EMLINK", `${name} has a second name somewhere else`);
        try { unlinkSync(d.at(name)); } catch (e: any) { if (e?.code !== "ENOENT") throw e; }
        try { fsyncSync(d.fd); } catch {}
        sizes?.delete(name);
      } finally { d.close(); }
    },
    /** Every save's new file a stop cut off before its rename, whatever its age, taken away. Only for the owner's start,
     *  before it saves anything (the scan's own clean-up leaves a file under a minute old, which a quick restart
     *  would never look at again). Returns how many went. */
    dropTemps(): number {
      const d = folder(false);
      if (!d) return 0;
      let n = 0;
      try {
        for (const name of readdirSync(d.at("."))) {
          if (!TMP.test(name)) continue;
          let st;
          try { st = lstatSync(d.at(name)); } catch { continue; }
          if (!st.isFile()) continue;
          try { unlinkSync(d.at(name)); n++; } catch {}
        }
        if (n) { try { fsyncSync(d.fd); } catch {} }
      } finally { d.close(); }
      sizes = null;
      return n;
    },
    /** Bytes one file here takes (0 when there's no such file), as last written or looked at. */
    size(name: string): number {
      return (sizes ??= scan()).get(name) ?? 0;
    },
    /** Bytes every file in the folder takes, together. */
    used(): number {
      let n = 0;
      for (const size of (sizes ??= scan()).values()) n += size;
      return n;
    },
  };
}
