// The layout template (src/lib/layouts.ts) and the owner's uploaded agent picture (data/agent-picture.<ext>, mode 600).

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config, DATA } from "./config.ts";
import { DEFAULT_LAYOUT, isLayoutId, layoutOf, LAYOUTS, type Layout } from "../src/lib/layouts.ts";

function configured(): string {
  if (!config.layout) return DEFAULT_LAYOUT;
  if (isLayoutId(config.layout)) return config.layout;
  console.error(`bwos: config layout "${config.layout}" isn't a layout (${LAYOUTS.map((l) => l.id).join(", ")}) — using ${DEFAULT_LAYOUT}`);
  return DEFAULT_LAYOUT;
}
const ID = configured();
/** The layout this OS shows its owner: the config's, fixed until a restart. */
export const current = (): string => ID;
export const look = (): Layout => layoutOf(ID);

// ── the agent picture ──
// Any OS owner can put up a picture of their primary agent: kept in the data folder (data/agent-picture.<ext>, mode 600),
// never in the repo, shown wherever that agent's face is (Crew, phone appearance). A new one moves the last one to
// data/agent-picture.prev.<ext>; nothing is deleted.
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
export const PICTURE_MAX = 5 * 1024 * 1024;
const TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  "image/png": { ext: "png", magic: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { ext: "jpg", magic: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/webp": { ext: "webp", magic: (b) => b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
};
const EXTS = Object.values(TYPES).map((t) => t.ext);
const pictureFile = (ext: string, prev = false) => join(DATA, `agent-picture${prev ? ".prev" : ""}.${ext}`);
/** The picture's file, when one has been put up. */
export function picture(): string | null {
  for (const ext of EXTS) if (existsSync(pictureFile(ext))) return pictureFile(ext);
  return null;
}
/** Changes whenever the picture does, so the page asks for the new one (the payload's agentPicture). */
export function pictureVersion(): string | null {
  const p = picture();
  if (!p) return null;
  const st = statSync(p);
  return `${Math.round(st.mtimeMs)}-${st.size}`;
}
function setAside() {
  const old = picture();
  if (!old) return;
  for (const ext of EXTS) rmSync(pictureFile(ext, true), { force: true }); // only the one before is kept
  renameSync(old, pictureFile(old.split(".").pop()!, true));
}
/** Put up a new picture: PNG, JPEG or WebP, by its bytes as well as its type, 5 MB at most. */
export function savePicture(type: string | undefined, bytes: Buffer) {
  const t = TYPES[(type ?? "").split(";")[0].trim().toLowerCase()];
  if (!t) throw fail(415, "a picture is a PNG, JPEG or WebP image");
  if (!bytes.length) throw fail(400, "the picture is empty");
  if (bytes.length > PICTURE_MAX) throw fail(413, "the picture is over 5 MB");
  if (!t.magic(bytes)) throw fail(415, "that file isn't the picture its type says it is");
  mkdirSync(DATA, { recursive: true });
  setAside();
  const tmp = `${pictureFile(t.ext)}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, pictureFile(t.ext));
  return { version: pictureVersion() };
}
/** Back to the built-in picture: the uploaded one goes to .prev (nothing is deleted). */
export function clearPicture() {
  setAside();
  return { version: null };
}
export const pictureBytes = (p: string) => readFileSync(p);
