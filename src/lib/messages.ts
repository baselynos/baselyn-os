// Messages (server/messages.ts, docs/MESSAGES.md): what the owner's screen gets from /os/api/messages, and the few
// rules both sides share. Pure: no DOM, no Node.

export const LIMITS = {
  text: 8000,          // characters in one text
  name: 60,            // a person's name as their card gives it
  label: 100,          // what a locked note is for
  username: 200,
  secret: 4000,
  url: 2048,
  note: 2000,
  askTitle: 200,
  askDetail: 2000,
  choice: 60,
  choices: 6,
  answerLine: 500,
} as const;

export const LOCKED_EXPIRY = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 } as const;
/** Locked notes are sent, opened and saved only over https or on the OS's own machine (server/secure-page.ts): what the
 *  owner is told anywhere else. */
export const NEEDS_HTTPS = "Open your OS by its https address to use locked notes.";
export type LockedExpiry = keyof typeof LOCKED_EXPIRY;
export const DEFAULT_CHOICES = ["Approve", "Not yet"] as const;
/** Asking for a key or password: an ask with `want`, answered by a locked note that says which ask it's for. Its two
 *  choices are what an OS from before this shows as buttons (it knows nothing of `want`), so it can be answered there too. */
export const SECRET_CHOICES = ["I'll send a locked note", "Not now"] as const;
export const INVITE_PREFIX = "bwos-people:v1:";

/** Where a link stands. asked: they used your invite and wait on your yes. waiting: you used theirs and wait on theirs.
 *  ended: they removed you, or their OS no longer knows the link. keyChanged: their OS answered with another key. */
export type PersonState = "asked" | "waiting" | "active" | "refused" | "removed" | "ended" | "keyChanged";

export type Network = {
  /** This OS can block someone by itself, with no mailbox (a person who joined with an invite). */
  blocks?: 1;
  safety?: 1; coverOffensive?: boolean; deletePending?: boolean; abuseContact?: string;
  /** This owner can let people on the line (makes join codes). */
  lineHost?: true;
  /** The line is invite only, and the last save had no code that works: ask for one. */
  needsCode?: true;
  /** Going online can bring App Links with it (server/online.ts). A screen that shows the words sends `for` (the mailbox)
   *  back as `appLinks` with its save, and that's the owner's yes. `said`: they said it already. Absent: it doesn't come. */
  appLinks?: { for: string; said: boolean };
  editable?: boolean; displayName?: string; offlineSearch?: boolean; hidePending?: boolean;
  photos?: boolean; photo?: string;
  handle: string; mode: "local" | "private" | "public"; presence: boolean; lastSeen: boolean; connected: boolean;
};
/** A join code for the line, as its host sees it after it was made (the code itself is shown once). */
export type JoinCode = { ref: string; who: string; made: number; used: number | null; expires: number };
export type Choice = { projectId?: string; kind: "project" | "song" | "skin" | "addon" | "plugin"; id: string; title: string; detail: string };
export type MessageShare = {
  kind: Choice["kind"] | "file"; title: string; detail: string; note?: string;
  role?: "viewer" | "collaborator"; origin?: string; state?: "offered" | "joined" | "declined" | "revoked";
  connection?: string; mime?: string; size?: number; url?: string;
};
export type Attachment = { id: string; name: string; mime: string; size: number; preview: boolean };
export type PersonView = {
  undo?: boolean; undoRevision?: number;
  /** Both OSes take reactions (theirs has said so): only then is one offered. */
  reacts?: boolean; reactRevision?: number;
  albums?: boolean;
  photo?: string;
  nickname?: string; profileName?: string;
  handle?: string; online?: boolean; lastSeen?: number;
  id: string; name: string; state: PersonState; role: "host" | "caller";
  /** "They match" was pressed on the check words. */
  checked: boolean; checkedAt: number | null;
  unread: number; lastAt: number | null; last: string | null;
  /** Only the presentation hints needed in the list. Older hosts omit these. */
  preview?: { dir: "in" | "out"; kind: ItemView["kind"]; share?: MessageShare["kind"]; media?: "gif" | "audio" | "video" | "photo" };
  /** They let you see when they've read and opened things (they say so; it changes when they switch it). */
  theirReceipts: boolean;
  /** Messages still on their way (held here until the other OS takes them). */
  waiting: number;
  /** Where their OS answers (a caller's link only). */
  host: string | null;
  /** Since when their OS couldn't be reached (null: it can be, or the link isn't on). A caller goes by its own calls
   *  failing, a host by the caller's knocks stopping. Kept in memory only: a restart starts over. */
  away: number | null;
  /** Since when their OS has said, signed, that it doesn't know this link (a caller's link only). Nothing is ended or
   *  wiped for it: the OS keeps asking. Kept in memory only. */
  unconfirmed: number | null;
  /** Their OS answered signed by another card key than the one this OS pinned (a caller's link only): shown, never acted
   *  on, until the owner says stop. The name that other card gives. */
  mismatch: { name: string; at: number } | null;
};

export type OutState = "queued" | "sent" | "delivered" | "failed";
export type LockedState = "sealed" | "opened" | "cleared" | "expired" | "sending" | "gone";
export type UndoRefusal = "identity" | "destination" | "wrong-side" | "restricted" | "expired" | "unsupported" | "queue" | "storage" | "send-changed";
export type UndoView = { state: "available"; until: number; local: boolean }
  | { state: "taking-back" | "waiting" | "taken-back" }
  | { state: "failed"; reason: UndoRefusal };
export type ItemView = {
  covered?: "words" | "picture";
  undo?: UndoView; removed?: true;
  /** One emoji each: the owner's own, and the other person's (src/lib/reactions.ts). */
  reactions?: { mine?: string; theirs?: string };
  seq: number; id: string; dir: "in" | "out"; at: number; kind: "text" | "locked" | "ask" | "answer" | "share";
  share?: MessageShare;
  attachments?: Attachment[];
  text?: string;
  /** Web addresses in a text, each with its YouTube video id when it is one (the cards are drawn from these). */
  links?: { url: string; youtube: string | null }[];
  /** saved: where Save to Vault put its value (an agent and the name), each once. */
  locked?: { label: string; opens: 1 | 3; opensLeft: number; expiresAt: number; state: LockedState; openedAt: number[]; saved?: { profile: string; name: string; at: number }[];
    /** The ask it answers (a key or password asked for), and where it was filed (the name in the password manager). */
    for?: string; filed?: { name: string; at: number } };
  /** want: it asks for a key or password, given in a locked note (never in the answer). */
  ask?: { title: string; detail: string; choices: string[]; want?: "secret"; answer: { choice: string; line: string; at: number } | null };
  answer?: { ask: string; title: string; choice: string; line: string };
  /** What happened to a message you sent. */
  /** waiting: held unsealed until their OS hands over a fresh key ("Waiting for their OS to come back"). */
  out?: { state: OutState; why?: string; waiting?: boolean; sentAt?: number; deliveredAt?: number; readAt?: number; openedAt?: number; watchedAt?: number };
  /** What you did with one you got: opened a link or card, pressed Watched. */
  mine?: { readAt?: number; openedAt?: number; watchedAt?: number };
};

export type Thread = {
  undoIds?: string[];
  person: PersonView; items: ItemView[]; more: boolean; read: number; previews: Record<string, unknown>;
  /** Where messages are missing because one of the two OSes went back to an older copy of its data (`mine`: this OS;
   *  `theirs`: the other): one plain line right after the message at place `after` (0: before the first), with when it
   *  was noticed (`at`). */
  gaps: { at: number; after: number; who: "mine" | "theirs" }[];
  /** Here at all: this OS can ask for a key or password (the phone app shows it only then: an OS from before it would
   *  send an ordinary question). filer: a locked note can be saved to its password manager. */
  keys?: { filer: boolean };
};
export type Overview = {
  network?: Network;
  me: { name: string; fingerprint: string };
  /** Where an invite says this OS answers when the owner doesn't give an address (projects.shareBaseUrl), or null. */
  address: string | null;
  settings: { receipts: boolean; coverOffensive?: boolean };
  people: PersonView[];
  invites: { id: string; url: string; createdAt: number; expiresAt: number; used: boolean }[];
  /** Messages that came in and couldn't be opened or checked (never shown), counted. */
  dropped: number;
};

/** Web addresses in a text, in order, each once (at most five). */
export function linksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
    const url = m[0].replace(/[),.;:!?\]]+$/, "");
    if (url.length <= LIMITS.url && URL.canParse(url) && !out.includes(url)) out.push(url);
    if (out.length >= 5) break;
  }
  return out;
}

// Requests never get mixed into conversations. Filter only the owner's already-loaded summaries.
export const mailboxTabs = ['Recent', 'Unread', 'Requests'] as const;
export type MailboxTab = typeof mailboxTabs[number];
export function mailboxRows(people: PersonView[], tab: MailboxTab, query: string) {
  const q = query.trim().toLowerCase().replace(/^@/, '');
  return people.filter(p => {
    const request = p.state === 'asked' || p.state === 'waiting';
    if (request !== (tab === 'Requests') || (tab === 'Unread' && !p.unread)) return false;
    return !q || [p.name, p.profileName, p.handle, p.last].some(v => v?.toLowerCase().includes(q));
  }).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
}

export function mailboxPreview(p: PersonView) {
  if (p.state !== 'active' || p.mismatch || p.unconfirmed || !p.last) return undefined;
  const hint = p.preview;
  const prefix = hint?.dir === 'out' ? 'You · ' : '';
  const media = hint?.media;
  const type = hint?.share;
  if (type === 'project') return { cover: p.last, text: prefix + 'Project · ' + p.last };
  if (media === 'audio') return { icon: 'mic', text: prefix + (/^voice[ _-]/i.test(p.last) ? 'Voice message' : 'Audio · ' + p.last) };
  if (media) return { icon: 'photo', text: prefix + ({ gif: 'GIF', photo: 'Photo', video: 'Video' })[media] };
  if (type) return { icon: type === 'song' ? 'music' : 'file', text: prefix + ({ song: 'Song', skin: 'Skin', plugin: 'Plugin', addon: 'Add-on', file: 'File' })[type] + ' · ' + p.last };
  return { icon: hint?.kind === 'locked' ? 'lock' : undefined, text: prefix + p.last };
}

// Before albums, a file lived in the share itself.
export function attachmentsOf(row: ItemView): Attachment[] {
  if (row.attachments) return row.attachments;
  const file = row.share;
  return file?.size && file.mime ? [{ id: row.id, name: file.title, size: file.size, mime: file.mime, preview: false }] : [];
}
