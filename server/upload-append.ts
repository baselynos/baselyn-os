// Shared by the phone upload spool and the private Messages spool. The caller owns the
// descriptor and persists the new offset only after the bytes have reached disk.
import { fsyncSync, ftruncateSync, readSync, writeSync } from "node:fs";

export function appendUpload(fd: number, written: number, bytes: Buffer, duplicate = false): "written" | "repeat" | "changed" {
  if (duplicate) {
    const last = Buffer.alloc(bytes.length);
    return readSync(fd, last, 0, last.length, written - last.length) === last.length && last.equals(bytes) ? "repeat" : "changed";
  }
  // A crash between the write and the cursor save can leave an unacknowledged tail.
  ftruncateSync(fd, written);
  for (let pos = 0; pos < bytes.length;) pos += writeSync(fd, bytes, pos, bytes.length - pos, written + pos);
  fsyncSync(fd);
  return "written";
}
