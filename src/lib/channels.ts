// Channels (Crew → Channels; engine: server/channels.ts): the shapes both sides share, and the few rules that must read
// the same on the server and on screen (a channel's address, who an @mention means, what counts as markup). Pure: no
// DOM, no Node, so the server, the UI and the tests all use this one file.

export type Section = { id: string; name: string; order: number; archived?: boolean };
export type Channel = {
  id: string; sectionId: string; slug: string; name: string; description: string;
  /** the agent (a Hermes profile id) that answers here, or null: a channel nobody answers in is a place to file things */
  defaultAgent: string | null;
  /** a project's id this channel is for, or null */
  project: string | null;
  /** with a default agent: every message the owner posts goes to it. Off: only an @mention or New thread does. */
  autoReply: boolean;
  archived: boolean; order: number;
  lastActivity: string | null; lastReadAt: string | null; createdAt: string;
  /** how far the owner has read: the `seq` of the newest post read (0: none). Posts are told apart by their place in
   *  the channel, never by their clock time (two posts in the same millisecond are still one after the other). */
  readSeq: number;
};
/** A web link on a post. `withheld`: one saved before Channels checked links as closely as it does now (or by an older
 *  OS) that the check refuses: it's sent with neither its address nor its label, only to say a link was there. */
export type ChannelLink = { label: string; url: string; withheld?: true };
/** A Crew chat a post belongs to: the agent's Hermes profile and the chat's session. */
export type ThreadRef = { profile: string; session: string };
/** What the agent said back to one message sent from a channel, as the OS heard it (cut short: the whole reply is in
 *  the chat). `working` until the reply ends. */
export type Answer = { state: "working" | "done" | "failed" | "stopped"; text: string; at: string };
export type PostKind = "post" | "thread" | "filed";
export type ChannelPost = {
  id: string; at: string; kind: PostKind;
  /** its place in the channel: 1 for the first post ever made there, never reused, never changed */
  seq: number;
  /** "owner", or the agent's id as its key says (never what a request claims) */
  by: string; byName: string;
  title?: string; body: string; links: ChannelLink[];
  /** an agent's post that waits on the owner */
  needsYou?: boolean;
  /** the agent the owner's message went to, from the moment it's posted (its chat, threadRef, follows once Hermes has made it) */
  to?: string;
  threadRef?: ThreadRef; answer?: Answer;
};
export type ThreadMark = "needs" | "working" | "new";
/** `writable`: Hermes' own database confirms the chat is there and started in the OS, so a reply can go into it; a
 *  channel offers Reply only then. `readOnly`: it can be opened but not written in from here (it came in from Discord or
 *  a schedule, or Hermes no longer has it: `gone`). Neither: nobody can say right now, and nothing is sent on trust. */
export type ThreadState = { mark?: ThreadMark; done?: true; writable?: true; readOnly?: true; gone?: true };
export type ChannelRow = Channel & { unread: number; needsYou: number; threads: number };
export type Roster = { id: string; name: string }[];
export type Overview = {
  /** `channels` asked with the archived ones: a channel is put away when it is archived itself or its section is */
  sections: Section[]; channels: ChannelRow[]; agents: Roster; unread: number; needsYou: number;
  /** the agents' own posts that wait on the owner and haven't been looked at (the linked chats are counted in Crew's chats) */
  postsNeedYou?: number;
  /** which channel each filed Crew chat is in: "profile:session" → channel id */
  filed: Record<string, string>;
};
export type Feed = { channel: ChannelRow; section: Section | null; posts: ChannelPost[]; more: boolean; threads: Record<string, ThreadState> };
export type CatchUpRow = {
  id: string; slug: string; name: string; section: string; unread: number; needsYou: number;
  posts: { id: string; at: string; by: string; byName: string; title: string; text: string; needsYou: boolean }[];
  threads: (ThreadRef & { mark: ThreadMark })[];
};
export type CatchUp = { unread: number; needsYou: number; channels: CatchUpRow[] };
/** What marking read did: the linked chats it read, and the agents whose chats it couldn't (their list wasn't readable,
 *  or the page hadn't loaded it), so the page can say so instead of calling everything read. */
export type ReadResult = { ok: true; channels?: number; threads: number; skipped: number; skippedAgents: string[] };

export const LIMITS = {
  sections: 24, channels: 120, name: 40, slug: 32, description: 200,
  title: 120, body: 4000, ownerBody: 8000, links: 8, url: 2000, label: 80, answer: 1500,
};
/** The most posts one refresh of an open channel carries (everything from the oldest post the page holds, the newest
 *  this many at most): the server cuts there, and the page keeps what it already held before the cut. */
export const FEED_SINCE_MAX = 500;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const threadKey = (r: ThreadRef) => `${r.profile}:${r.session}`;

/** A channel's address from its name: "Research & Ideas" → "research-ideas". Empty when the name has nothing to use. */
export const slugOf = (name: string) =>
  name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, LIMITS.slug).replace(/-+$/, "");

const handle = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
/** The agents a message @mentions, in the order written, each once: by name ("@Mira", "@mira") or by profile id. */
export function mentioned(text: string, agents: Roster): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|[\s(>])@([A-Za-z][\w-]{0,39})/g)) {
    const w = handle(m[1]);
    const hit = agents.find((a) => handle(a.name) === w || a.id.toLowerCase() === w);
    if (hit && !out.includes(hit.id)) out.push(hit.id);
  }
  return out;
}

/** Why this text can't go in a post, or null: a channel takes plain text and Markdown, never HTML. Code (in backticks
 *  or a fenced block) is shown as written, so it may hold anything; a Markdown link goes to a web or mail address only. */
const PICTURE = "A post can't carry a picture. Put its address in links instead.";
const label = (v: string) => v.trim().replace(/\s+/g, " ").toLowerCase();
export function markupProblem(text: string): string | null {
  const open = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ").replace(/<(?:https?:\/\/|mailto:)[^<>\s]*>/gi, " ");
  if (/<\/?[A-Za-z][^<>]*>|<!--|<![A-Za-z]|<\?/.test(open)) return "Send plain text or Markdown, not HTML. Put any HTML inside a code block.";
  if (/!\[[^\]]*\]\s*[([]/.test(open)) return PICTURE;
  // a picture by reference: ![label] with [label]: address somewhere else in the text
  const defined = new Set([...open.matchAll(/^[ \t]{0,3}\[([^\]]+)\]:/gm)].map((m) => label(m[1])));
  if (defined.size) for (const m of open.matchAll(/!\[([^\]]+)\]/g)) if (defined.has(label(m[1]))) return PICTURE;
  for (const m of open.matchAll(/\]\(\s*<?\s*([A-Za-z][A-Za-z0-9+.-]*):/g)) if (!/^(https?|mailto)$/i.test(m[1])) return "A link in a post goes to a web address (http or https).";
  for (const m of open.matchAll(/^[ \t]{0,3}\[[^\]]+\]:\s*<?\s*([A-Za-z][A-Za-z0-9+.-]*):/gm)) if (!/^(https?|mailto)$/i.test(m[1])) return "A link in a post goes to a web address (http or https).";
  return null;
}

/** What a channel draws of Markdown, for a post and for an agent's reply alike (src/components/ui.tsx applies it after
 *  the Markdown is parsed, so no spelling of a picture gets round it): nothing that fetches, and a link only to a web
 *  address. Posts are checked on the way in too (markupProblem); a reply is the agent's own words and never was. */
export const CHANNEL_RENDER = {
  dropTags: ["img", "picture", "source", "svg", "image", "math", "video", "audio", "track", "object", "embed", "iframe"],
  dropAttrs: ["src", "srcset", "poster", "background", "ping", "longdesc", "lowsrc", "dynsrc"],
} as const;
/** A web address a channel may link to (http or https, written in full, no sign-in in it), or null. */
export function webHref(href: unknown): string | null {
  if (typeof href !== "string" || !/^https?:\/\//i.test(href.trim())) return null;
  try {
    const u = new URL(href.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && u.hostname ? u.href : null;
  } catch { return null; }
}

/** Markdown's own marks taken off, so a one-line preview reads as words: a fence's lines, [words](address), list and
 *  heading marks, bold and code marks. The words stay, in order (it's shown as text, never drawn as Markdown). */
const unmarked = (text: string) => text
  .replace(/^[ \t]*(```|~~~).*$/gm, " ")
  .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
  .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
  .replace(/^[ \t]*(#{1,6}|>+|[-*+]|\d+[.)])[ \t]+/gm, "")
  .replace(/\*\*|~~|`/g, "")
  .replace(/(^|[\s(])\*(?=\S)([^*\n]+?)\*(?=$|[\s).,;:!?])/gm, "$1$2");
/** The first words of a post, on one line, for a list or a notice. */
export const firstLine = (text: string, max = 160) => {
  const t = unmarked(text).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

// What a new OS starts with (only when it has no channels file yet). The owner's own OS gets his working layout; anyone
// else's gets two neutral sections. Everything here can be renamed, moved or archived afterwards.
export type SeedSection = { name: string; channels: { slug: string; name: string; description: string; agent?: true }[] };
export const STOCK_SEED: SeedSection[] = [
  { name: "Inbox & Capture", channels: [
    { slug: "inbox", name: "inbox", description: "Anything to sort later. Drop it here." },
    { slug: "links", name: "links", description: "Links worth keeping, with a line on why." },
  ] },
  { name: "Command Center", channels: [
    { slug: "general", name: "general", description: "Day-to-day talk with your agent.", agent: true },
    { slug: "recaps", name: "recaps", description: "What the crew finished: morning briefs, end-of-day recaps." },
  ] },
  { name: "Research & Creative", channels: [
    { slug: "research", name: "research", description: "Questions to look into, and what came back." },
    { slug: "studio", name: "studio", description: "Images, video, voice and music in the works." },
  ] },
  { name: "Operations", channels: [
    { slug: "ops", name: "ops", description: "Servers, schedules and anything that needs fixing." },
  ] },
];
export const PLAIN_SEED: SeedSection[] = [
  { name: "Inbox", channels: [{ slug: "inbox", name: "inbox", description: "Anything to sort later. Drop it here." }] },
  { name: "Topics", channels: [{ slug: "general", name: "general", description: "Day-to-day talk with your agent.", agent: true }] },
];
