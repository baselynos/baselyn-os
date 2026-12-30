// Copy one open file into another by reading and writing the two FileHandles directly. A stream built on a descriptor
// closes that descriptor when it fails or is aborted (Node 22, autoClose off or not), so the handle's owner later closes
// a number that may by then be someone else's. Here nothing but the handles ever holds the descriptors.
import type { FileHandle } from "node:fs/promises";

const CHUNK = 1 << 20;
export const changed = () => Object.assign(new Error("The file changed while it was copied"), { code: "ECHANGED" });

/** Copy `from` from its start into `to` from its start, checking `signal` between chunks. With `limit`, never writes past
 *  it: a source that has more (one that grew since it was measured) is refused. Returns the bytes copied. */
export async function copyHandle(from: FileHandle, to: FileHandle, { limit, signal }: { limit?: number; signal?: AbortSignal } = {}) {
  const buffer = Buffer.allocUnsafe(CHUNK);
  for (let at = 0; ;) {
    signal?.throwIfAborted();
    // At the limit, ask for one byte more: getting it means the source grew.
    const { bytesRead } = await from.read(buffer, 0, limit === undefined ? CHUNK : Math.min(CHUNK, limit - at + 1), at);
    if (!bytesRead) return at;
    if (limit !== undefined && at + bytesRead > limit) throw changed();
    for (let done = 0; done < bytesRead;) done += (await to.write(buffer, done, bytesRead - done, at + done)).bytesWritten;
    at += bytesRead;
  }
}
