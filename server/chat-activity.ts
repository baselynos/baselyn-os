// Replies the OS is carrying right now, by chat: every turn sent from an OS tab or the phone line goes through
// comms.readChatStream, which tells this when it starts, what each event was, and when it ends. Held in memory only
// (a restart forgets it; Hermes' saved rows still say a reply is under way, server/chat-marks.ts).
//   working   a stream for this chat is open and hasn't ended
//   waiting   the agent stopped in this chat to ask the owner (Allow / Deny), and nobody has answered yet: from
//             server/chat-approvals.ts, which holds every such question, a phone line chat's too
// Turns started on Discord or elsewhere never come through here; their approvals can't be tied to a chat.
import * as chatApprovals from "./chat-approvals.ts";

type Live = { since: number; runs: number };
const live = new Map<string, Live>(); // "profile:session" → its open streams
const ended = new Map<string, number>(); // "profile:session" → when the OS last saw a reply there end (ms)
const listeners = new Set<(profile: string) => void>();
const key = (profile: string, session: string) => `${profile}:${session}`;
const changed = (profile: string) => { for (const fn of listeners) { try { fn(profile); } catch {} } };

export function begin(profile: string, session: string) {
  const k = key(profile, session), l = live.get(k);
  if (l) l.runs++;
  else live.set(k, { since: Date.now(), runs: 1 });
  changed(profile);
}
export function end(profile: string, session: string) {
  const k = key(profile, session), l = live.get(k);
  if (!l) return;
  if (--l.runs <= 0) { live.delete(k); standing.delete(k); }
  ended.set(k, Date.now());
  if (ended.size > 2000) ended.delete(ended.keys().next().value!);
  changed(profile);
}

// Chats stopped on a question that came with nothing to answer it by but the chat's own buttons (an older Hermes), so
// chat-approvals.ts can't hold it. Any sign that the reply goes on clears it.
const standing = new Set<string>();
export function stands(profile: string, session: string, yes: boolean) {
  const k = key(profile, session);
  if (yes === standing.has(k) || yes && !live.has(k)) return;
  if (yes) standing.add(k); else standing.delete(k);
  changed(profile);
}

/** What the OS knows about a profile's chats this moment. */
export function of(profile: string) {
  const working = new Set<string>(), waiting = new Set(chatApprovals.sessions(profile)), endedAt = new Map<string, number>();
  const head = `${profile}:`;
  for (const k of live.keys()) if (k.startsWith(head)) working.add(k.slice(head.length));
  for (const k of standing) if (k.startsWith(head)) waiting.add(k.slice(head.length));
  for (const [k, at] of ended) if (k.startsWith(head)) endedAt.set(k.slice(head.length), at);
  return { working, waiting, endedAt };
}

export function onChange(fn: (profile: string) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
chatApprovals.onChange(changed);
