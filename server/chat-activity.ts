// Replies the OS is carrying right now, by chat: every turn sent from an OS tab or the phone line goes through
// comms.readChatStream, which tells this when it starts, what each event was, and when it ends. Held in memory only
// (a restart forgets it; Hermes' saved rows still say a reply is under way, server/chat-marks.ts).
//   working   a stream for this chat is open and hasn't ended
//   waiting   its newest event was approval.request: the agent stopped to ask the owner (Allow / Deny in the chat). Any
//             later event (a tool starting, words, the run ending) means it was answered, and so does the stream ending.
//             Past APPROVAL_MS it's dropped as well: Hermes gives up on an approval by then (approvals.timeout ≤ 600 s).
// Turns started on Discord or elsewhere never come through here; their approvals can't be tied to a chat.
type Live = { since: number; waiting: number | null; runs: number };
const live = new Map<string, Live>(); // "profile:session" → its open streams
const ended = new Map<string, number>(); // "profile:session" → when the OS last saw a reply there end (ms)
const listeners = new Set<(profile: string) => void>();
const APPROVAL_MS = 11 * 60_000;
const key = (profile: string, session: string) => `${profile}:${session}`;
const changed = (profile: string) => { for (const fn of listeners) { try { fn(profile); } catch {} } };

export function begin(profile: string, session: string) {
  const k = key(profile, session), l = live.get(k);
  if (l) l.runs++;
  else live.set(k, { since: Date.now(), waiting: null, runs: 1 });
  changed(profile);
}
export function event(profile: string, session: string, name: string) {
  const l = live.get(key(profile, session));
  if (!l || !name) return;
  if (name === "approval.request") { l.waiting = Date.now(); changed(profile); }
  // only an event that shows the run moved on clears it (not one this doesn't know, which could come while it waits)
  else if (l.waiting !== null && /^(tool|assistant|run|approval)\./.test(name)) { l.waiting = null; changed(profile); }
}
export function end(profile: string, session: string) {
  const k = key(profile, session), l = live.get(k);
  if (!l) return;
  if (--l.runs <= 0) live.delete(k);
  ended.set(k, Date.now());
  if (ended.size > 2000) ended.delete(ended.keys().next().value!);
  changed(profile);
}

/** What the OS knows about a profile's chats this moment. */
export function of(profile: string, now = Date.now()) {
  const working = new Set<string>(), waiting = new Set<string>(), endedAt = new Map<string, number>();
  const head = `${profile}:`;
  for (const [k, l] of live) {
    if (!k.startsWith(head)) continue;
    const sid = k.slice(head.length);
    working.add(sid);
    if (l.waiting !== null && now - l.waiting < APPROVAL_MS) waiting.add(sid);
  }
  for (const [k, at] of ended) if (k.startsWith(head)) endedAt.set(k.slice(head.length), at);
  return { working, waiting, endedAt };
}

export function onChange(fn: (profile: string) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
