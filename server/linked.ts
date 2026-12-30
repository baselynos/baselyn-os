// Files from a chat: a file an agent linked in a conversation (MEDIA:/abs/path), opened from that conversation, can be
// previewed and downloaded wherever it is on this machine: a review folder, a scratch checkout, /tmp. Two checks decide:
//   • linked: the path is written in that conversation. "crew:<profile>:<session>" looks in that Hermes session's own
//     messages (state.db, read-only); "room:<id>" in the room's messages, but only the owner's own and the Hermes
//     agents' (never a connected AI's, an AI outside this OS, nor Claude's or Codex's, which only ever see the room's
//     words: a path one of them writes is text, not a file someone put in front of the owner). Nothing else is opened
//     this way, so the OS never becomes a browser for every folder on the machine: only what someone put in front of
//     The owner in a chat.
//     An add-on can name a source of its own that isn't a chat (addons/server.ts `linked`, server/addon-kit.ts
//     LinkedSource): a plain word, whose own check says whether a path is one of its files.
//   • not blocked (server/blocked.ts), whoever linked it. Logins, keys, secrets, databases, browser profiles and the system's
//     own folders never open, here or under the agent folders (server/media.ts asks the same question), and nor does one
//     of the OS's own private files (its settings, Connect an AI's keys…) under any name, a hard link to one included
//     (server/files.ts isPrivateFile).
// The owner's only: the routes refuse a request carrying an agent key (server/index.ts). Read-only: nothing here writes.
import { existsSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import * as features from "./features.ts";
import { stateDb } from "./comms.ts";
import { rowsOf } from "./hermes-mirror.ts";
import { hung, realpath, ShareAway, stat, unlessAway } from "./share-fs.ts";
import * as rooms from "./rooms.ts";
import { blocked } from "./blocked.ts";
import { assertPublicIdentity, isPrivateFile } from "./files.ts";
import type { LinkedSource } from "./addon-kit.ts";
import { SERVER_ADDONS } from "../addons/server.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const LINE = "It's in the folder the phone line shares with the OS. Open it from the phone's talk.";
const PRIVATE = "It's one of the OS's own private files.";

// ── Linked in that conversation ──────────────────────────
// the add-ons' own sources (a plain word each)
const SOURCES = new Map<string, LinkedSource>(SERVER_ADDONS.flatMap((a) => a.linked ?? []).filter((s) => /^[a-z][a-z0-9-]{1,31}$/.test(s.from)).map((s) => [s.from, s]));
/** An add-on's own source of files, by its name (Office and the preview say where a file is from with it). */
export const sourceOf = (from: string): LinkedSource | null => SOURCES.get(from) ?? null;
const NAMED = [...SOURCES.keys()].map((n) => `|${n}`).join("");
export const FROM = new RegExp(`^(crew:[a-z0-9][a-z0-9_-]{0,63}:[A-Za-z0-9_.-]{1,128}|room:[a-z0-9-]{4,40}${NAMED})$`);
const HITS = new Map<string, number>(); // "from\npath" → when it was last found (a found link stays found: messages aren't edited)
const KEEP_MS = 10 * 60_000, KEEP_MAX = 500;

const keyOf = (from: string, abs: string) => `${from.startsWith("room:") && features.on("appLine")}\n${from}\n${abs}`;
const known = (from: string, abs: string) => Date.now() - (HITS.get(keyOf(from, abs)) ?? 0) < KEEP_MS;
function keep(from: string, abs: string) {
  if (HITS.size >= KEEP_MAX) HITS.delete(HITS.keys().next().value!);
  HITS.set(keyOf(from, abs), Date.now());
}
const IN_CHAT = "select 1 from messages where session_id = ? and (instr(content, ?) > 0 or instr(codex_message_items, ?) > 0) limit 1";
const IN_CHAT_OLD = "select 1 from messages where session_id = ? and instr(content, ?) > 0 limit 1"; // an older database

/** `linked` for a request: an agent's chat, which can be a long one, is read by the readers' thread (server/hermes-mirror.ts).
 *  Once found it's known, so what asks again right after (Office) reads nothing. */
export async function linkedAside(from: string, abs: string): Promise<boolean> {
  if (!from.startsWith("crew:") || SOURCES.has(from)) return linked(from, abs);
  if (known(from, abs)) return true;
  const [, profile, session] = from.split(":"), file = stateDb(profile);
  if (!config.hermes.profiles.some((p) => p.id === profile) || !existsSync(file)) return false;
  const found = (await rowsOf(file, IN_CHAT, [session, abs, abs]).catch(() => rowsOf(file, IN_CHAT_OLD, [session, abs]))).length > 0;
  if (found) keep(from, abs);
  return found;
}
/** Is `abs` written in that conversation? */
export function linked(from: string, abs: string): boolean {
  if (known(from, abs)) return true;
  const archived = from.startsWith("room:") && features.on("appLine");
  let found = false;
  if (SOURCES.has(from)) found = SOURCES.get(from)!.has(abs);
  else if (from.startsWith("crew:")) {
    const [, profile, session] = from.split(":");
    if (!config.hermes.profiles.some((p) => p.id === profile)) return false;
    const file = stateDb(profile);
    if (!existsSync(file)) return false;
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const has = (sql: string, ...args: string[]) => !!db!.prepare(sql).get(...args);
      try { found = has(IN_CHAT, session, abs, abs); } catch { found = has(IN_CHAT_OLD, session, abs); }
    } catch { found = false; } finally { db?.close(); }
  } else if (from.startsWith("room:")) {
    try { found = (archived ? rooms.history(from.slice(5)) : rooms.get(from.slice(5))).messages.some((m) => typeof m.text === "string" && rooms.trustedSpeaker(m) && m.text.includes(abs)); }
    catch { found = false; }
  }
  if (found) keep(from, abs);
  return found;
}

/** In a folder the phone line can also write (the hand-off, the private sockets folder)? Those change under the OS at any
 *  moment, so nothing in them is opened by its path: the phone line hands those files over itself (app-line/handoff.ts). */
export function lineFolder(abs: string): boolean {
  const { uploadSpool, osSocket, adminSocket } = config.appLine;
  return [uploadSpool, osSocket && dirname(osSocket), adminSocket && dirname(adminSocket)].some((dir) => {
    if (!dir) return false;
    let real = resolve(dir);
    try { real = realpathSync(real); } catch {}
    return [resolve(dir), real].some((root) => abs === root || abs.startsWith(root + "/"));
  });
}

const NOT_THERE = "That file isn't there any more. It was moved, renamed or deleted.";
function mayAsk(abs: string, from: string) {
  if (!FROM.test(from)) throw fail(400, "Which chat is this file from?");
  if (typeof abs !== "string" || !abs.startsWith("/") || abs.includes("\u0000") || abs.split("/").includes("..")) throw fail(400, "absolute path required");
  const why = blocked(abs) ?? (lineFolder(abs) ? LINE : null);
  if (why) throw fail(403, `${basename(abs)} can't be opened from the OS. ${why}`);
}
const notIn = (from: string) => fail(403, sourceOf(from)?.notIn ?? "That file isn't linked in this conversation.");
function mayOpen(abs: string, real: string, st: BigIntStats) {
  const whyReal = blocked(real) ?? (lineFolder(real) ? LINE : null) ?? (isPrivateFile(real, st) ? PRIVATE : null);
  if (whyReal) throw fail(403, `${basename(abs)} can't be opened from the OS. ${whyReal}`);
  if (!st.isFile()) throw fail(400, "That's a folder, not a file.");
  // not one of the OS's own private files under another name (judged by what the file is, whatever it's called)
  try { assertPublicIdentity(st); } catch { throw fail(403, `${basename(abs)} can't be opened from the OS. ${PRIVATE}`); }
  return real;
}
/** The real path of a file linked in `from`, or an error that says why not (403 blocked or not linked, 404 gone). */
export async function linkedPath(abs: string, from: string): Promise<string> {
  mayAsk(abs, from);
  if (!await linkedAside(from, abs)) throw notIn(from);
  const real = await realpath(abs).catch(unlessAway(null));
  if (real === null) throw fail(404, NOT_THERE);
  return mayOpen(abs, real, await stat(real, { bigint: true }));
}
/** The same at once, for Office (its routes ask linkedAside first, so the chat isn't read here). */
export function linkedNow(abs: string, from: string): string {
  mayAsk(abs, from);
  if (!linked(from, abs)) throw notIn(from);
  if (hung(abs)) throw new ShareAway();
  let real: string;
  try { real = realpathSync(abs); } catch { throw fail(404, NOT_THERE); }
  return mayOpen(abs, real, statSync(real, { bigint: true }));
}
