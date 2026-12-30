// Media the agents reference (MEDIA:/abs/path in replies) — served to the Comms chat.
// Only media/document types, only under known roots, never dotfiles or secret folders.
// Asked from the chat that linked it (`from`, server/linked.ts), a file anywhere else opens too, unless it's blocked.
// Asked from a room, only what someone the OS trusts there linked opens, under the agent folders too (below).
// Every read is from one opened, checked descriptor (server/files.ts openRealAside), never by opening the path again. These
// folders can be on a share: everything here waits for it without holding anyone else up (server/share-fs.ts).
import { homedir } from "node:os";
import { extname, join, sep } from "node:path";
import { config } from "./config.ts";
import { blocked } from "./blocked.ts";
import { lineFolder, linkedPath } from "./linked.ts";
import { assertPublicIdentity, isPrivateFile, openRealAside } from "./files.ts";
import { realpath, stat, unlessAway } from "./share-fs.ts";

const H = homedir();
const ROOTS = async () => (await Promise.all([
  join(H, ".hermes"), "/tmp/hermes", join(H, "workspace"), config.library.root, config.finance.invoiceDir,
  config.nas.share || config.nas.root, ...config.library.sources.map((s) => s.path), ...config.projects.roots.map((r) => r.path),
].filter(Boolean).map((r) => realpath(r).catch(() => null)))).filter((r) => r !== null); // (one that isn't there, or isn't answering, holds nothing just now)
const OK = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".mp4", ".webm", ".mov", ".mp3", ".wav", ".m4a", ".weba", ".ogg", ".pdf"]);
const DENY = /\/\.(ssh|gnupg|config)\/|\/secure-files\/|\/\.env/;
// (never one of the OS's own private files, a hard link to one included: server/files.ts isPrivateFile)
const inRoots = async (real: string) => !DENY.test(real) && !blocked(real) && !lineFolder(real) && (await ROOTS()).some((r) => real.startsWith(r + sep)) && !isPrivateFile(real, await stat(real, { bigint: true }));
/** Not one of the OS's own private files under another name (a second name for a channel's posts, say, put in a media
 *  folder): judged by what the file is. The routes that send a file's bytes check again on the file as they open it. */
async function ours(real: string) {
  const st = await stat(real, { bigint: true });
  try { assertPublicIdentity(st); } catch { throw new Error("That file is private to the OS."); }
  return real;
}

const isFile = (p: string) => stat(p).then((st) => st.isFile(), unlessAway(false));

export async function mediaPath(p: string, from = ""): Promise<string> {
  if (!p || !p.startsWith("/")) throw new Error("absolute path required");
  if (!OK.has(extname(p).toLowerCase())) throw new Error("not a media file");
  if (from) return usualOrLinked(() => mediaPath(p), p, from);
  if (!await isFile(p)) throw new Error("not found");
  const real = await realpath(p);
  if (!await inRoots(real)) throw new Error("outside media folders");
  return ours(real);
}

// Text documents agents point at (MEDIA:/abs/notes.md, reports, prompts): read for the preview drawer.
// Same roots and deny-list as media; text types only; capped so a runaway log can't flood the browser.
// `anyType`, for a file linked in `from`: whatever it is (a zip to download, a Word file for the preview).
const DOC = new Set([".md", ".markdown", ".txt", ".json", ".csv", ".yaml", ".yml", ".log", ".html", ".xml", ".toml"]);
const DOC_MAX = 2 * 1024 * 1024;
export async function docPath(p: string, from = "", anyType = false): Promise<string> {
  if (!p || !p.startsWith("/")) throw new Error("absolute path required");
  if (!anyType && !DOC.has(extname(p).toLowerCase())) throw new Error("not a text document");
  if (from) return usualOrLinked(() => docPath(p), p, from);
  if (!DOC.has(extname(p).toLowerCase())) throw new Error("not a text document");
  if (!await isFile(p)) throw new Error("not found");
  const real = await realpath(p);
  if (!await inRoots(real)) throw new Error("outside readable folders");
  return ours(real);
}
// under the agent folders the usual rules answer; anywhere else, the chat it was linked in (server/linked.ts).
// A room is asked first and alone: a room holds words from AIs outside this OS (Settings → Connect an AI), and a path one
// of them wrote must not open just because it happens to be under an agent folder. Only a path the owner or one of the
// OS's own agents wrote there opens from a room (linked.ts `linked`, rooms.trustedSpeaker).
async function usualOrLinked(usual: () => Promise<string>, p: string, from: string) {
  if (from.startsWith("room:")) return linkedPath(p, from);
  try { return await usual(); } catch (e) { unlessAway(null)(e); }
  return linkedPath(p, from);
}

/** A media file or document, checked as above, then opened once and checked again on what was opened (a hard link to
 *  one of the OS's private files is refused by what it is, not by its name). Stream it from the result; close it if not. */
export const openMedia = async (p: string, from = "") => openRealAside(await mediaPath(p, from));
export const openDoc = async (p: string, from = "", anyType = false) => openRealAside(await docPath(p, from, anyType));

export async function readDoc(p: string, from = "") {
  const file = await openDoc(p, from);
  try {
    const abs = file.real;
    const base = { abs, name: abs.split("/").pop() ?? abs, size: file.size, mtime: file.mtime.toISOString() };
    if (file.size > DOC_MAX) return { ...base, kind: "too-big" as const, content: null };
    return { ...base, kind: /\.(md|markdown)$/i.test(abs) ? ("markdown" as const) : ("text" as const), content: (await file.bytes()).toString("utf8") };
  } finally { file.close(); }
}
