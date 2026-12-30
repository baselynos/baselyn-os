// Which recording a file is. Its name and size don't say: two clips can share both, and a name is used again once its
// file has moved on. `fileMark` is short enough to keep and quick enough to ask on every page (the size and both ends of
// the file, where a phone's recording holds its times and its index); `sameFile` reads both whole, for before one of them
// is let go. No link is followed. A file that isn't there is null / false; one that can't be read throws.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";

const END = 64 * 1024, PIECE = 1024 * 1024;
type Opened = { file: FileHandle; size: number };

async function opened(abs: string): Promise<Opened | null> {
  const file = await open(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code ?? "")) return null;
    throw error;
  });
  if (!file) return null;
  try {
    const info = await file.stat();
    if (info.isFile()) return { file, size: info.size };
  } catch (error) { await file.close(); throw error; }
  await file.close();
  return null;
}
/** `length` bytes from `from`, or as many as there are. */
async function bytes({ file }: Opened, from: number, length: number) {
  const buffer = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const { bytesRead } = await file.read(buffer, got, length - got, from + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buffer.subarray(0, got);
}

export async function fileMark(abs: string): Promise<string | null> {
  const one = await opened(abs);
  if (!one) return null;
  try {
    const hash = createHash("sha256").update(await bytes(one, 0, Math.min(END, one.size)));
    if (one.size > END) hash.update(await bytes(one, Math.max(END, one.size - END), END));
    return `${one.size}-${hash.digest("hex").slice(0, 32)}`;
  } finally { await one.file.close(); }
}

export async function sameFile(a: string, b: string): Promise<boolean> {
  const one = await opened(a);
  if (!one) return false;
  try {
    const two = await opened(b);
    if (!two) return false;
    try {
      if (one.size !== two.size) return false;
      for (let at = 0; at < one.size; at += PIECE) {
        const [x, y] = await Promise.all([bytes(one, at, PIECE), bytes(two, at, PIECE)]);
        if (!x.length || !x.equals(y)) return false;
      }
      return true;
    } finally { await two.file.close(); }
  } finally { await one.file.close(); }
}
