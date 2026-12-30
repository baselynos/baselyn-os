import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export type ProfileText = { text: string; updated: number; truncated: boolean };

/** Read only the measured prefix of a regular file, without following a link to it. */
export function readProfileText(path: string, limit: number): ProfileText | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile()) return null;
    const bytes = Buffer.allocUnsafe(Math.min(info.size, limit));
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (!count) break;
      read += count;
    }
    const truncated = info.size > limit && read === limit;
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, read), { stream: truncated });
    return { text, updated: info.mtimeMs, truncated };
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
}
