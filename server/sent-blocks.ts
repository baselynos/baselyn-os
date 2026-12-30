// Which "where we left off" blocks the OS itself put in front of a chat's messages (server/project-note.ts), so every
// reader takes off exactly those and nothing else (server/chat-blocks.ts stripBlocks, `sent`).
//   • Recorded when the turn is SENT, not when it completes: a failed or stopped turn's message can still be in the
//     chat's history, and it must not show there as the owner's words.
//   • Per chat, by the compression chain's first id (comms.chatRoot): a continuation of a compressed chat is the same
//     chat. The record never depends on the chat still being in a project: a block the OS sent stays the OS's after the
//     chat is taken out of its project.
//   • Each entry is a hash of the block's exact text, never the text: data/sent-blocks.json, mode 600, the newest
//     PER_CHAT hashes per chat and the newest MAX chats. When the cap drops an old hash, that old block shows in the
//     chat's history as text: the safe direction (nothing the owner wrote is ever hidden); a stripped message is only
//     ever one whose leading block the OS provably sent. Anything in the file that isn't that shape counts as no record.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "./config.ts";
import { blockHash } from "./chat-blocks.ts";
import { writeLedger } from "./chat-once.ts";

const FILE = join(DATA, "sent-blocks.json");
const PER_CHAT = 32, MAX = 2000, MAX_BYTES = 4 * 1024 * 1024, KEY = /^[\w.-]{1,64}\/[\w.:-]{1,256}$/, HASH = /^[0-9a-f]{32}$/;
type Rec = { at: number; h: string[] };

let store: Record<string, Rec> | null = null;
function read(): Record<string, Rec> {
  try {
    if (statSync(FILE).size > MAX_BYTES) return {};
    const v: unknown = JSON.parse(readFileSync(FILE, "utf8"));
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, Rec> = {};
    for (const [k, r] of Object.entries(v as Record<string, any>)) {
      if (!KEY.test(k) || !r || !Number.isFinite(r.at) || !Array.isArray(r.h)) continue;
      out[k] = { at: r.at, h: r.h.filter((x: unknown): x is string => typeof x === "string" && HASH.test(x)).slice(-PER_CHAT) };
    }
    return out;
  } catch { return {}; }
}
const load = () => (store ??= read());
// (never throws, never leaves its temp file: server/chat-once.ts writeLedger. A record that couldn't be written is
// still kept by this process, so its history hides the block until a restart; after one, it shows as text: the safe way)
const save = () => writeLedger(FILE, () => {
  const s = load(), keys = Object.keys(s);
  if (keys.length > MAX) for (const k of keys.sort((a, b) => s[a].at - s[b].at).slice(0, keys.length - MAX)) delete s[k];
  return JSON.stringify(s);
});

/** The block the OS is putting in front of a message to this chat (`root`: the chain's first id), recorded as sent. */
export function recordSent(profile: string, root: string, block: string) {
  const k = `${profile}/${root}`;
  if (!KEY.test(k)) return;
  const s = load(), h = blockHash(block), cur = s[k]?.h.filter((x) => x !== h) ?? [];
  s[k] = { at: Date.now(), h: [...cur, h].slice(-PER_CHAT) };
  save();
}

/** The hashes of the blocks the OS sent this chat (`root`: the chain's first id); empty for a chat it never sent one. */
export function sentTo(profile: string, root: string): ReadonlySet<string> {
  return new Set(load()[`${profile}/${root}`]?.h ?? []);
}
