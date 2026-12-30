// Add a file through a directory descriptor already fenced by the caller. A receipt saved before publish
// lets a retry recognize the exact file it linked, including when the process stopped after the link.
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdtemp, open, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import { fileIdentity } from "../blocked.ts";
import { numberedName } from "../files.ts";
import { fail } from "./shared.ts";

export type Placement = { stage: string; dirId: string; fileId: string; version: string; name: string; done: boolean };
type Target = (name: string) => string;

const stat = (at: string): Promise<BigIntStats | null> => lstat(at, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
  if (e.code === "ENOENT") return null;
  throw e;
});
export const projectFileVersion = (st: BigIntStats) => `${fileIdentity(st)}:${st.size}:${st.mtimeNs}`;
const isOwnFile = (st: BigIntStats | null, id: string) => !!st?.isFile() && fileIdentity(st) === id;
const isOwnDir = (st: BigIntStats | null, id: string) => !!st?.isDirectory() && fileIdentity(st) === id;
const blob = (dir: FileHandle) => `/proc/self/fd/${dir.fd}/file`;
const openDir = (at: string) => open(at, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);

async function recover(at: Target, r: Placement) {
  if (!/^\.bwos-phone-[a-zA-Z0-9]{6}$/.test(r.stage) || r.name !== basename(r.name) || r.name.startsWith(".")) fail("failed", "The uploaded file could not be restored.");
  if (!isOwnDir(await stat(at(r.stage)), r.dirId)) return null;
  const dir = await openDir(at(r.stage));
  try {
    if (isOwnDir(await dir.stat({ bigint: true }), r.dirId) && isOwnFile(await stat(blob(dir)), r.fileId)) return dir;
  } catch (error) {
    await dir.close();
    throw error;
  }
  await dir.close();
  return null;
}

async function clean(at: Target, stage: string, dirId: string, dir: FileHandle, fileId: string | null) {
  if (fileId && isOwnFile(await stat(blob(dir)), fileId)) await unlink(blob(dir));
  if (isOwnDir(await stat(at(stage)), dirId)) await rmdir(at(stage));
}

export async function publishProjectFile(at: Target, check: () => Promise<void>, base: string, previous: Placement | undefined,
  save: (receipt: Placement) => void, fill: (staged: string) => Promise<void>, checkLast: () => void) {
  if (previous) {
    const final = await stat(at(previous.name));
    if (previous.done || isOwnFile(final, previous.fileId)) {
      if (!previous.done) save({ ...previous, done: true });
      const dir = await recover(at, previous);
      if (dir) {
        try { await clean(at, previous.stage, previous.dirId, dir, previous.fileId); }
        catch { /* retrying can still finish the cleanup */ }
        finally { await dir.close(); }
      }
      return { ...previous, done: true };
    }
  }
  let stage = previous?.stage ?? "", dirId = previous?.dirId ?? "", fileId = previous?.fileId ?? "", version = previous?.version ?? "";
  let dir = previous ? await recover(at, previous) : null;
  let preserve = false;
  try {
    if (!dir) {
      stage = basename(await mkdtemp(at(".bwos-phone-")));
      dir = await openDir(at(stage));
      dirId = fileIdentity(await dir.stat({ bigint: true }));
      await fill(blob(dir));
      const st = await stat(blob(dir));
      if (!st?.isFile() || st.nlink !== 1n) fail("failed", "The file changed while it was being prepared.");
      fileId = fileIdentity(st);
      version = projectFileVersion(st);
    }
    for (let n = 1; n <= 500; n++) {
      const name = n === 1 ? base : numberedName(base, n);
      if (await stat(at(name))) continue;
      await check();
      checkLast();
      const desired = { stage, dirId, fileId, version, name, done: false };
      save(desired);
      try { await link(blob(dir), at(name)); }
      catch (e: any) { if (e?.code === "EEXIST") continue; throw e; }
      preserve = true;
      const done = { ...desired, done: true };
      save(done);
      preserve = false;
      return done;
    }
    return fail("failed", "Too many files here have that name. Choose a different name.");
  } finally {
    if (dir) {
      try {
        if (!preserve) await clean(at, stage, dirId, dir, fileId || null);
      } catch { /* the receipt still identifies a published file */ }
      finally { await dir.close(); }
    }
  }
}
