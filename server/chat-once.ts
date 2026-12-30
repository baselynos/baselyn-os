// A block the OS puts in front of the owner's message in a Crew chat, sent once per version per chat: the machinery the
// chat note (server/chat-note.ts) and a project's "where we left off" note (server/project-note.ts) share.
//   • A chat gets the block when its record says it hasn't had this version (a new chat, a chat already running when the
//     block first ships, a new version since its last one).
//   • Recorded only once Hermes has finished the turn that carried it (run.completed): that turn is in its history. A
//     turn that failed or was stopped may never have reached it, so the next one carries it again (at worst the agent
//     reads it twice).
//   • Two sends at once to a chat that needs it: only one carries it (the first in; the other goes without), for at most
//     ten minutes: a send whose stream is still open after that no longer keeps the next one from carrying it.
//   • After Hermes compresses a chat (a run.completed for another session id than the one it last finished in) the
//     summary may have lost it, so it goes once more.
//   • A compressed chat and its continuations are one chat (Bruce Works OS keys them by the compression chain's first id,
//     comms.chatRoot, which the caller passes as `root`). A send straight to a continuation the record hasn't seen yet
//     (the chat was compressed somewhere the OS didn't watch, Discord or the phone) carries it at once, the same way.
//   • `sent`: told the block each time a send carries it, when it goes (not when it completes): server/sent-blocks.ts
//     records it there so every reader can take exactly that text off again.
//   • The record (data/<file>, profile/session → version, mode 600, the newest 2000) is the app's own; it says only which
//     chats have had which version. Anything in it that isn't that shape counts as no record.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { config, DATA } from "./config.ts";

/** Writes one of these small records whole: a fresh, randomly named file only this process made (exclusive create,
 *  owner-only), swapped in by rename. Never throws: a failure is logged in one line (no contents) and the temp file is
 *  always removed, so a full disk or a bad data folder never stops the owner's message. Shared by server/sent-blocks.ts. */
export function writeLedger(file: string, body: () => string) {
  let tmp: string | null = null;
  try {
    mkdirSync(DATA, { recursive: true });
    const name = `${file}.${randomBytes(8).toString("hex")}.tmp`;
    const fd = openSync(name, "wx", 0o600);
    tmp = name;
    try { const b = Buffer.from(body()); for (let at = 0; at < b.length;) at += writeSync(fd, b, at, b.length - at); } finally { closeSync(fd); }
    renameSync(name, file);
    tmp = null;
  } catch (e: any) {
    console.warn(`[records] couldn't save ${basename(file)}: ${e?.code ?? "error"}`);
  } finally {
    if (tmp) try { unlinkSync(tmp); } catch {}
  }
}

const SESSION = /^[\w.:-]{1,256}$/, MAX = 2000, MAX_BYTES = 1024 * 1024, HOLD_MS = 10 * 60_000;

/** A version: a number (a wording's version) or a short string (a content hash, "none"). 0 is "send again". */
export type Version = number | string;
type Rec = { v: Version; at: number; seen?: string }; // seen: the session id its last turn finished in, when not its own
const isVersion = (v: unknown): v is Version => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 128);
const isRec = (r: any): r is Rec => !!r && typeof r === "object" && !Array.isArray(r) && isVersion(r.v) && Number.isFinite(r.at)
  && (r.seen === undefined || typeof r.seen === "string");

export type TurnOpts = {
  clock?: () => number; holdMs?: number;
  /** The compression chain's first id (comms.chatRoot); the session id itself when not given. */
  root?: string;
  /** Called with the block each time a send carries it (server/sent-blocks.ts). */
  sent?: (block: string) => void;
};
/** What one turn would put in front, or null for nothing this turn (and nothing recorded). */
export type Want = { v: Version; block: string } | null;

/** One record file's worth of chats. */
export function onceLedger(name: string) {
  const FILE = join(DATA, name);
  let store: Record<string, Rec> | null = null;
  function read(): Record<string, Rec> {
    try {
      if (statSync(FILE).size > MAX_BYTES) return {};
      const v: unknown = JSON.parse(readFileSync(FILE, "utf8"));
      if (!v || typeof v !== "object" || Array.isArray(v)) return {};
      const out: Record<string, Rec> = {};
      for (const [k, r] of Object.entries(v)) if (isRec(r)) out[k] = { v: r.v, at: r.at, ...(r.seen ? { seen: r.seen.slice(0, 256) } : {}) };
      return out;
    } catch { return {}; }
  }
  const load = () => (store ??= read());
  // (never throws: a record that can't be written is logged, and the owner's message goes anyway; this process still
  // remembers it, and at worst a later start sends the block once more)
  const save = () => writeLedger(FILE, () => {
    const s = load();
    const keys = Object.keys(s);
    if (keys.length > MAX) for (const k of keys.sort((a, b) => s[a].at - s[b].at).slice(0, keys.length - MAX)) delete s[k];
    return JSON.stringify(s);
  });
  // A chat's record from before records were kept by the compression chain's first id (an OS before 2026-12-05 kept it
  // under whichever id the send went to): a record under this continuation's own id that's newer than the first id's
  // (or the only one) becomes the first id's, as it stood (its last turn finished in that continuation), so a chat that
  // already had the block doesn't get it again.
  function promote(k: string, profile: string, sid: string, root: string) {
    const s = load(), old = s[`${profile}/${sid}`];
    if (sid === root || !old) return;
    if (!s[k] || old.at > s[k].at) s[k] = { v: old.v, at: old.at, seen: old.seen ?? sid };
    delete s[`${profile}/${sid}`];
    save();
  }

  // Chats a send in flight is carrying the block to, and since when. A send holds it at most HOLD_MS: a stream that never
  // ends (Hermes' keep-alives forever) can't keep every later send of that chat from carrying it.
  const carrying = new Map<string, { since: number }>();

  return {
    /** One turn sent from the OS's Crew chat. `want` says what this chat should have now (asked once, when the message
     *  goes); `input` puts its block in front when the chat's record says it hasn't had that version (and no other send
     *  in flight is carrying it, or the one that is has held it past the time limit); `onRun` sees the run's events;
     *  `done` once the turn's stream is over. */
    turn(profile: string, sid: string, want: () => Want, { clock = Date.now, holdMs = HOLD_MS, root = sid, sent }: TurnOpts = {}) {
      if (!SESSION.test(sid) || !SESSION.test(root) || !config.hermes.profiles.some((p) => p.id === profile)) return null;
      const k = `${profile}/${root}`;
      promote(k, profile, sid, root);
      let carried: Version | null = null, held: { since: number } | null = null, toSeen = false;
      // (a send whose hold was taken over after the time limit leaves the newer one's alone)
      const release = () => { if (held && carrying.get(k) === held) carrying.delete(k); held = null; };
      return {
        input(text: string) {
          const w = want();
          if (!w) return text;
          const rec = load()[k];
          // sent straight to a continuation this record hasn't seen: compressed where the OS didn't watch
          const unseen = sid !== root && (rec?.seen ?? root) !== sid;
          if (rec?.v === w.v && !unseen) return text;
          const other = carrying.get(k);
          if (other && clock() - other.since < holdMs) return text;
          carried = w.v;
          toSeen = unseen;
          held = { since: clock() };
          carrying.set(k, held);
          sent?.(w.block);
          return `${w.block}\n\n${text}`;
        },
        onRun(event: string, data?: any) {
          if (!event.startsWith("run.")) return;
          const s = load();
          // Hermes finished the turn that carried it: it's in the chat's history now (and, sent to a continuation the
          // record hadn't seen, that continuation is where the chat now is)
          if (carried !== null && event === "run.completed") { s[k] = { ...s[k], v: carried, at: Date.now(), ...(toSeen ? { seen: sid } : {}) }; save(); }
          if (event === "run.completed" || event === "run.failed" || event === "run.cancelled") release();
          // Compressed: the run finished in a session other than the one it last finished in (Hermes carries a compressed
          // chat on in a continuation). The summary may have dropped the block, so the next turn carries it again, once:
          // later turns that keep reporting that same continuation aren't new compressions.
          const now = typeof data?.session_id === "string" ? data.session_id.slice(0, 256) : "";
          if (event === "run.completed" && now && s[k] && now !== (s[k].seen ?? root)) { s[k] = { v: 0, at: Date.now(), seen: now }; save(); }
        },
        done: release,
      };
    },
  };
}
