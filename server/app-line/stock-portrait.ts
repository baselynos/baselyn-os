import { lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { closeupBox, type Closeup } from "../../src/lib/crew-closeup.ts";
import { fileIdentity, fileVersion, openChecked } from "./fence.ts";

// The bundled portraits are 384px square. Allow room for a new set, with bounded input and decode sizes.
const MAX_BYTES = 2 * 1024 * 1024, MAX_PIXELS = 1024 * 1024;

export function stockPortrait(root: string, id: string) {
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  try {
    const abs = join(realpathSync(root), "public", "bots", id + ".png");
    const info = lstatSync(abs, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.size <= 0 || info.size > MAX_BYTES || realpathSync(abs) !== abs) return null;
    return { abs, size: Number(info.size), version: fileVersion(info, fileIdentity(info)) };
  } catch { return null; }
}

type Stock = NonNullable<ReturnType<typeof stockPortrait>> & { closeup: Closeup };
const closeups = new Map<string, Buffer>();

/** The phone reference and the cache both change on an in-place edit or a change to the crop. */
export function stockCloseup(stock: Stock, on: () => boolean) {
  const { abs, version, closeup } = stock;
  const cut = `${version}:closeup:${closeup.zoom}:${closeup.x}:${closeup.y}`;
  async function readBytes(): Promise<Buffer | null> {
    if (!on()) return null;
    const kept = closeups.get(cut);
    if (kept) return kept;
    const file = await openChecked(abs, on).catch(() => null);
    if (!file) return null;
    try {
      if (file.version !== version || !file.size || file.size > MAX_BYTES) return null;
      // A growing file must not turn this into an unbounded read.
      const bytes = Buffer.alloc(file.size);
      for (let pos = 0; pos < bytes.length;) {
        const { bytesRead } = await file.handle.read(bytes, pos, bytes.length - pos, pos);
        if (!bytesRead) return null;
        pos += bytesRead;
      }
      if (!on()) return null;
      const picture = sharp(bytes, { animated: false, limitInputPixels: MAX_PIXELS });
      const { format, width, height } = await picture.metadata();
      if (format !== "png" || !width || !height || width * height > MAX_PIXELS) return null;
      const made = await picture.extract(closeupBox(width, height, closeup)).png().toBuffer();
      if (!on()) return null;
      if (closeups.size >= 16) closeups.delete(closeups.keys().next().value!);
      closeups.set(cut, made);
      return made;
    } catch { return null; }
    finally { await file.handle.close(); }
  }
  return { cut, readBytes };
}
