// The files the owner handed over in a Crew chat, as the OS took them in: what lets the chat draw them as tiles
// (src/views/chat-steps.tsx OwnerMessage) instead of the block's text.
//
// A message from the owner's side isn't always the owner typing in the OS's chat window: a chat that came in from
// Discord, a reply sent in from a channel or the phone, a block typed by hand. So the text alone never makes tiles. Only
// here, where the folders are known, does a message's files block count: when the chat started in the OS (the same rule
// as writing in it, comms.writableSource), and every file it names is really in the folder the OS's own chat upload puts
// them in (Library `Inbox/<agent>/From <owner>/`, src/views/comms.tsx uploadAttachments), there now, by its real path,
// with no link leading out, and still the file that message sent: the size the block printed, and not written after the
// message was saved. Then that user turn gets `files`; otherwise the block stays text, whole.
//
// Only the Crew history route adds it (server/index.ts); comms.messages itself never does, so the phone line, Crew
// search, a room's catch-up and the exports read what they always read (test/crew-live.test.ts holds that).
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { config } from "./config.ts";
import * as comms from "./comms.ts";
import { splitOwnerMessage, type OwnerFile } from "../src/lib/chat-steps.ts";
import { forwardInput, readForwarded } from "../src/lib/outside-material.ts";
import { bytes } from "../src/lib/format.ts";

/** How long after a message was saved its file's modified time may say it was written, and still be that file. The upload
 *  finishes before the message can go (src/views/comms.tsx withFiles sends only finished uploads), so the true order is
 *  file, then message; the slack covers the share settling the time late (11 ms measured on the NAS mount, server/
 *  project-note.ts) and the NAS's clock against this machine's. A file put at that path later, after the one the message
 *  sent was moved away (the Library's archive) and its name came free, is newer than this and stays out. */
export const SENT_SLACK_S = 60;

/** The folder the OS's chat upload files this agent's files in, by its real path; null when it isn't there. */
function uploadFolder(profile: string): string | null {
  const name = config.hermes.profiles.find((p) => p.id === profile)?.name;
  if (!name || !config.library.root || /[/\\]/.test(name) || name === "." || name === "..") return null;
  try { return realpathSync(join(config.library.root, "Inbox", name, `From ${config.instance.owner}`)); } catch { return null; }
}

/** Whether the chat started in the OS: Hermes' own database first; without one to ask, the chat list's word. Not known: no. */
async function startedHere(profile: string, sid: string): Promise<boolean> {
  const known = comms.chatKnown(profile, sid);
  if (known === null) return false;
  if (known) return comms.writableSource(known.source);
  try {
    const row = (await comms.sessions(profile, 200)).find((c: any) => c?.id === sid);
    return !!row && comms.writableSource(row.source);
  } catch { return false; }
}

/** The file the upload put there for this message: by its real path, directly in that folder, a plain file, the size the
 *  block printed (as the composer prints it), and not written after the message was saved (`sentAt`, Hermes' seconds). */
function sentFile(folder: string, f: OwnerFile, sentAt: unknown): boolean {
  if (!isAbsolute(f.path) || typeof sentAt !== "number" || !Number.isFinite(sentAt)) return false;
  try {
    const real = realpathSync(f.path);
    if (dirname(real) !== folder || !real.startsWith(folder + sep)) return false;
    const st = statSync(real);
    return st.isFile() && bytes(st.size) === f.size && st.mtimeMs / 1000 <= sentAt + SENT_SLACK_S;
  } catch { return false; }
}

/** Gives each owner's turn whose files block names only files the OS took in for this chat its `files` (in place). */
export async function markOwnerFiles(profile: string, sid: string, turns: any[]): Promise<void> {
  const owner = config.instance.owner;
  const head = `[Files from ${owner} — saved on this machine]`;
  const asked = turns.filter((t) => t?.role === "user" && typeof t.content === "string" && t.content.includes(head));
  if (!asked.length) return;
  const folder = uploadFolder(profile);
  if (!folder || !(await startedHere(profile, sid))) return;
  for (const t of asked) {
    const { files } = splitOwnerMessage(t.content, owner);
    if (files.length && files.every((f) => sentFile(folder, f, t.ts))) t.files = files.map(({ path, name, type, size }): OwnerFile => ({ path, name, type, size }));
  }
}

// An upload reference is issued by the Library upload route for the owner's Crew composer.
const uploads = new Map<string, { profile: string; name: string; abs: string; type: string; size: number; identity: string; at: number }>();
const uploadLife = 24 * 60 * 60_000;
function identity(path: string, folder: string) {
  if (dirname(realpathSync(path)) !== folder) return;
  const st = lstatSync(path, { bigint: true });
  if (st.isFile()) return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":");
}

export function rememberChatUpload(profile: string, name: string, file: { abs: string; type: string; size: number }) {
  const folder = uploadFolder(profile);
  if (!folder) return;
  try {
    const id = identity(file.abs, folder);
    if (!id) return;
    const ref = randomUUID();
    uploads.set(ref, { profile, name, ...file, identity: id, at: Date.now() });
    if (uploads.size > 2048) uploads.delete(uploads.keys().next().value!);
    return ref;
  } catch { return; }
}

export function verifiedWebForward(profile: string, raw: unknown, input: string, images: unknown) {
  if (!raw || typeof raw !== "object") return;
  const { forwarded, text, uploads: refs, attachment } = raw as Record<string, unknown>;
  if (!forwarded || typeof forwarded !== "object" || typeof (forwarded as Record<string, unknown>).kind !== "string") return;
  const source = readForwarded(forwarded);
  if (!source || typeof text !== "string" || !Array.isArray(refs) || refs.length > 32 || new Set(refs).size !== refs.length
    || refs.some(ref => typeof ref !== "string") || (attachment !== undefined && !refs.includes(attachment))) return;
  const folder = refs.length ? uploadFolder(profile) : null;
  if (refs.length && !folder) return;
  try {
    const files = [];
    for (const ref of refs) {
      const file = uploads.get(ref);
      if (!file || file.profile !== profile || Date.now() - file.at > uploadLife || identity(file.abs, folder!) !== file.identity) return;
      files.push(file);
    }
    const chosen = files[refs.indexOf(attachment)];
    const data = { forwarded: source, text, files: chosen ? [{ name: chosen.name, path: chosen.abs }] : [] };
    const body = forwardInput(source.note ?? "", text, source, data.files);
    const owner = files.filter(f => f !== chosen);
    const suffix = owner.length ? `\n\n[Files from ${config.instance.owner} — saved on this machine]\n`
      + owner.map(f => `- ${f.abs} (${f.type}, ${bytes(f.size)})`).join("\n") : "";
    const paths = files.filter(f => f.type === "image").map(f => f.abs);
    if (input === body + suffix && JSON.stringify(images ?? []) === JSON.stringify(paths)) return { data, input: body + suffix, images: paths };
  } catch { return; }
}
