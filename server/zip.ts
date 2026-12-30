// Streaming ZIP writer for editor handoffs. Entries are stored, not compressed (video doesn't shrink and this keeps
// the NAS read the only cost), and ZIP64 records kick in for files or archives past 4 GB. Every size is known up
// front, so the exact byte length is too: browsers show real download progress.
// Each file's CRC-32 must be known before it's written (the caller caches it per file): macOS's unarchiver (ditto /
// Archive Utility) rejects ZIP64 entries whose CRC and sizes trail the data in a "data descriptor", which is how
// streaming zips usually do it. The CRC is still recomputed on the way through, and a mismatch (the file changed
// since it was measured) aborts the download rather than handing the editor a corrupt archive.
import { createReadStream } from "node:fs";
import { once } from "node:events";
import { crc32 } from "node:zlib";
import type { Writable } from "node:stream";

export type ZipEntry = { name: string; mtime?: Date } & ({ abs: string; size: number; crc: number } | { data: Buffer });

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

type Planned = { e: ZipEntry; name: Buffer; size: number; zip64: boolean; offset: number; crc: number; dosTime: number; dosDate: number };

const sizeOf = (e: ZipEntry) => ("data" in e ? e.data.length : e.size);

function dos(d = new Date()) {
  const y = Math.max(1980, d.getFullYear());
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2), date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

function plan(entries: ZipEntry[], forceZip64 = false) {
  let offset = 0;
  const items: Planned[] = entries.map((e) => {
    const name = Buffer.from(e.name.replace(/^\/+/, ""), "utf8");
    const size = sizeOf(e);
    const zip64 = forceZip64 || size >= MAX32;
    const t = dos(e.mtime);
    const p: Planned = { e, name, size, zip64, offset, crc: 0, dosTime: t.time, dosDate: t.date };
    offset += 30 + name.length + (zip64 ? 20 : 0) + size;
    return p;
  });
  const cdOffset = offset;
  let cdSize = 0;
  for (const p of items) cdSize += 46 + p.name.length + centralExtraLen(p);
  const needs64 = forceZip64 || items.length >= MAX16 || cdOffset >= MAX32 || cdSize >= MAX32 || items.some((p) => p.zip64 || p.offset >= MAX32);
  const total = cdOffset + cdSize + (needs64 ? 56 + 20 : 0) + 22;
  return { items, cdOffset, cdSize, needs64, total };
}

function centralExtraLen(p: Planned) {
  const n = (p.zip64 ? 2 : 0) + (p.offset >= MAX32 ? 1 : 0);
  return n ? 4 + 8 * n : 0;
}

/** CRC-32 of a file on disk (for ZipEntry.crc). */
export async function fileCrc32(abs: string) {
  let crc = 0;
  for await (const c of createReadStream(abs, { highWaterMark: 1 << 20 })) crc = crc32(c as Buffer, crc);
  return crc >>> 0;
}

/** Total bytes the archive will be — for Content-Length. */
export const zipLength = (entries: ZipEntry[], forceZip64 = false) => plan(entries, forceZip64).total;

async function put(out: Writable, buf: Buffer) {
  if (out.destroyed) throw new Error("client went away");
  if (!out.write(buf)) await once(out, "drain");
}

/** Writes the archive to `out`. Throws (leaving the stream to be destroyed) if a file changed size mid-read. */
export async function writeZip(out: Writable, entries: ZipEntry[], opts: { forceZip64?: boolean } = {}) {
  const { items, cdOffset, cdSize, needs64 } = plan(entries, opts.forceZip64);
  let written = 0;
  const w = async (b: Buffer) => { await put(out, b); written += b.length; };

  for (const p of items) {
    if (written !== p.offset) throw new Error("zip: offset drift");
    const want = "data" in p.e ? crc32(p.e.data) >>> 0 : p.e.crc >>> 0;
    // local file header with the CRC and sizes up front; names are UTF-8 (flag bit 11)
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(p.zip64 ? 45 : 20, 4);
    h.writeUInt16LE(0x0800, 6);
    h.writeUInt16LE(0, 8);
    h.writeUInt16LE(p.dosTime, 10);
    h.writeUInt16LE(p.dosDate, 12);
    h.writeUInt32LE(want, 14);
    h.writeUInt32LE(p.zip64 ? MAX32 : p.size, 18);
    h.writeUInt32LE(p.zip64 ? MAX32 : p.size, 22);
    h.writeUInt16LE(p.name.length, 26);
    h.writeUInt16LE(p.zip64 ? 20 : 0, 28);
    await w(h);
    await w(p.name);
    if (p.zip64) {
      const x = Buffer.alloc(20);
      x.writeUInt16LE(0x0001, 0);
      x.writeUInt16LE(16, 2);
      x.writeBigUInt64LE(BigInt(p.size), 4);
      x.writeBigUInt64LE(BigInt(p.size), 12);
      await w(x);
    }

    let crc = 0, n = 0;
    if ("data" in p.e) {
      crc = crc32(p.e.data);
      n = p.e.data.length;
      await w(p.e.data);
    } else {
      for await (const chunk of createReadStream(p.e.abs, { highWaterMark: 1 << 20 })) {
        crc = crc32(chunk as Buffer, crc);
        n += (chunk as Buffer).length;
        if (n > p.size) throw new Error(`${p.e.name} grew while zipping`);
        await w(chunk as Buffer);
      }
    }
    if (n !== p.size) throw new Error(`${p.e.name} changed size while zipping (${n} of ${p.size} bytes)`);
    if ((crc >>> 0) !== want) throw new Error(`${p.e.name} changed while zipping (checksum mismatch)`);
    p.crc = want;
  }

  if (written !== cdOffset) throw new Error("zip: central directory offset drift");
  for (const p of items) {
    const extraLen = centralExtraLen(p);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 45, 4);          // made by: Unix, 4.5
    c.writeUInt16LE(p.zip64 || p.offset >= MAX32 ? 45 : 20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(p.dosTime, 12);
    c.writeUInt16LE(p.dosDate, 14);
    c.writeUInt32LE(p.crc >>> 0, 16);
    c.writeUInt32LE(p.zip64 ? MAX32 : p.size, 20);
    c.writeUInt32LE(p.zip64 ? MAX32 : p.size, 24);
    c.writeUInt16LE(p.name.length, 28);
    c.writeUInt16LE(extraLen, 30);
    c.writeUInt16LE(0, 32);                     // comment
    c.writeUInt16LE(0, 34);                     // disk
    c.writeUInt16LE(0, 36);                     // internal attrs
    c.writeUInt32LE((0o100644 << 16) >>> 0, 38); // -rw-r--r--
    c.writeUInt32LE(p.offset >= MAX32 ? MAX32 : p.offset, 42);
    await w(c);
    await w(p.name);
    if (extraLen) {
      const x = Buffer.alloc(extraLen);
      x.writeUInt16LE(0x0001, 0);
      x.writeUInt16LE(extraLen - 4, 2);
      let o = 4;
      if (p.zip64) { x.writeBigUInt64LE(BigInt(p.size), o); o += 8; x.writeBigUInt64LE(BigInt(p.size), o); o += 8; }
      if (p.offset >= MAX32) x.writeBigUInt64LE(BigInt(p.offset), o);
      await w(x);
    }
  }

  const count = items.length;
  if (needs64) {
    const z = Buffer.alloc(56);
    z.writeUInt32LE(0x06064b50, 0);
    z.writeBigUInt64LE(44n, 4);
    z.writeUInt16LE((3 << 8) | 45, 12);
    z.writeUInt16LE(45, 14);
    z.writeUInt32LE(0, 16);
    z.writeUInt32LE(0, 20);
    z.writeBigUInt64LE(BigInt(count), 24);
    z.writeBigUInt64LE(BigInt(count), 32);
    z.writeBigUInt64LE(BigInt(cdSize), 40);
    z.writeBigUInt64LE(BigInt(cdOffset), 48);
    const zAt = written;
    await w(z);
    const l = Buffer.alloc(20);
    l.writeUInt32LE(0x07064b50, 0);
    l.writeUInt32LE(0, 4);
    l.writeBigUInt64LE(BigInt(zAt), 8);
    l.writeUInt32LE(1, 16);
    await w(l);
  }
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(0, 4);
  e.writeUInt16LE(0, 6);
  // -1 only in the fields that overflow; the ZIP64 record above carries the real values
  e.writeUInt16LE(Math.min(count, MAX16), 8);
  e.writeUInt16LE(Math.min(count, MAX16), 10);
  e.writeUInt32LE(Math.min(cdSize, MAX32), 12);
  e.writeUInt32LE(Math.min(cdOffset, MAX32), 16);
  e.writeUInt16LE(0, 20);
  await w(e);
  return written;
}
