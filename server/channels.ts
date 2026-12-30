// Channels (Crew → Channels; the owner's chat roadmap, piece 4): the owner's own place for what used to go to Discord.
// Sections hold channels; a channel holds posts, oldest first:
//   • a post: a note or a link the owner dropped in, or what an agent posted through the agent API (a recap, a find,
//     a heads-up). An agent's post is plain text or Markdown, checked on the way in, and signed with the name its key
//     gives it, never one it sends.
//   • a thread: a message the owner sent to an agent from the channel. The OS starts a Crew chat with that agent (or
//     carries on the channel's running one) and reads the reply to the end here, whether or not a browser stays open.
//     The chat is an ordinary Crew chat: its state (Needs OK, Working, New, Done) is the Crew list's own
//     (server/chat-marks.ts), and it opens in Crew with one click.
//   • a filed chat: a Crew chat that already existed, put in a channel the way one is moved into a project.
// Read and unread: every post has its place in its channel (`seq`, counted up from 1, never reused), and a channel keeps
// the place the owner has read up to. Unread is the agents' posts past that plus the linked chats with something new.
// Nothing here touches Discord or anyone's cron jobs: agents post in when the owner points them here.
//
// Files: everything is in ONE private folder, data/channels/ (700, files 600; server/private-store.ts, which follows no
// link and saves through a new file renamed into place). Only this module reads or writes it, and no file route of the
// OS opens anything in it (server/index.ts registers it with the private paths; server/files.ts knows its files by what
// they are, whatever name reaches them):
//   channels.json            the sections and the channels
//   <channel id>.json        that channel's posts, how far it's read, and the chats it links
//   <channel id>.older-N.json  posts moved out of the live file once it passed 5,000 posts or 16 MiB as written (N
//                            counts up; never dropped, still read back by "Show earlier posts", the unread count and
//                            Catch up). No file here comes near the 128 MiB private-store.ts reads back.
//   rate.json                when each agent posted in the last hour
// A change is worked out on a copy, saved, and only then becomes what the OS answers with: a save that fails leaves
// everything, on disk and in memory, as it was. A change that takes two files (older posts moving out, a post in an
// older file, a chat filed from one channel into another) is both or neither: when the second save fails, the first is
// put back as it was. A new OS gets a starting set, once, only when it has no channels.json.
// A file that's there but can't be read is never written over: every call says so instead.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA, hermesKey } from "./config.ts";
import { redact } from "./redact.ts";
import { lookingAt, notify, tell } from "./notify.ts";
import { ContentError } from "./content-files.ts";
import { OWNER, STOCK } from "./instance.ts";
import { log } from "./content.ts";
import { privateStore } from "./private-store.ts";
import * as comms from "./comms.ts";
import * as chatMarks from "./chat-marks.ts";
import * as chatActivity from "./chat-activity.ts";
import * as chatFiling from "./chat-filing.ts";
import { agentTurn } from "./agent-turn.ts";
import * as features from "./features.ts";
import * as projects from "./projects.ts";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../src/lib/secret-line.ts";
import type { Action, Param } from "./agent-routes.ts";
import {
  FEED_SINCE_MAX, LIMITS, PLAIN_SEED, SLUG, STOCK_SEED, firstLine, markupProblem, mentioned, slugOf, threadKey,
  type Answer, type CatchUp, type CatchUpRow, type Channel, type ChannelLink, type ChannelPost, type ChannelRow, type Feed, type Overview, type ReadResult, type Roster,
  type Section, type ThreadRef, type ThreadState,
} from "../src/lib/channels.ts";
import type { Update, Updates } from "../src/lib/crew-updates.ts";

type Kit = {
  on: (method: string, pattern: string, h: (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  agentOf: (req: IncomingMessage) => string | null;
};
// what the index keeps of a channel (its activity and read place live with its posts, so one change is one save)
type Kept = Omit<Channel, "lastActivity" | "lastReadAt" | "readSeq"> & { was?: string[] };
type Store = { v: 2; sections: Section[]; channels: Kept[] };
/** A chat a channel links: how many of its posts name it, and the place of its filed card when it was filed here. */
type Link = ThreadRef & { n: number; filed?: number };
/** One file of older posts: its number, the places it holds, and what an unread count needs without opening it. */
type Arch = { n: number; first: number; last: number; count: number; agents: number; needs: number };
type Book = { next: number; read: number; readAt: string | null; activity: string | null; archives: Arch[]; links: Link[]; posts: ChannelPost[] };

const CH_ID = /^ch-[0-9a-f]{8}$/, SEC_ID = /^sec-[0-9a-f]{8}$/, POST_ID = /^p[0-9a-f]{12}$/, SESSION = /^[\w.:@+-]{1,200}$/;
const KEEP_POSTS = 4000, MAX_POSTS = 5000; // past MAX the oldest are moved to a file of their own, never dropped
const AGENT_HOURLY = 60, HOUR = 3_600_000; // posts one agent may make in an hour, across every channel
const SAME_WITHIN = 10 * 60_000;           // the same post again inside this is the same post (a job that retried)
const MIB = 1024 * 1024, forTest = (name: string) => (process.env.NODE_ENV === "test" && Number(process.env[name]) > 0 ? Number(process.env[name]) : 0);
// every file here, together (posts are never dropped, so this is what bounds the disk); a test may set its own
const QUOTA = forTest("BWOS_CHANNELS_QUOTA_BYTES") || 256 * MIB;
// One file, as written: a live file past this has its oldest posts moved out (as it does past MAX_POSTS) until what
// stays is about half of it, and a file of older posts is cut at it. A post can be far bigger written than typed (eight
// links whose letters are each percent-written, nine bytes for one), so the count alone bounds nothing; this keeps
// every file well under what private-store.ts will read back (READ_MAX, 128 MiB). A test may set its own.
const BOOK_BYTES = forTest("BWOS_CHANNELS_BOOK_BYTES") || 16 * MIB, KEEP_BYTES = Math.floor(BOOK_BYTES / 2);
export const UNREADABLE = "Channels can't be read on your OS right now, so nothing was changed. Check it on the OS.";
export const UNSAVED = "Channels couldn't be saved on your OS just now, so nothing was changed. Try again in a moment.";

const bad = (msg: string, code = 400, extra?: Record<string, unknown>) => new ContentError(code, msg, extra);
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Text someone typed: no NULs or other control characters (tabs and line breaks stay), none of the marks that turn
 *  text around on screen, line ends as "\n". */
const typed = (v: unknown) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "");
function oneLine(v: unknown, max: number, what: string) {
  if (typeof v !== "string") throw bad(`${what} must be text`);
  const t = typed(v).replace(/\s+/g, " ").trim();
  if (t.length > max) throw bad(`${what} can be up to ${max} characters`);
  return t;
}
function block(v: unknown, max: number, what: string) {
  if (typeof v !== "string") throw bad(`${what} must be text`);
  const t = typed(v).trim();
  if (t.length > max) throw bad(`${what} can be up to ${max.toLocaleString("en-US")} characters (that was ${t.length.toLocaleString("en-US")}). Split it, or link to the rest.`, 413);
  return t;
}

// ── who can answer ───────────────────────────────────────
const known = (profile: unknown): profile is string => typeof profile === "string" && config.hermes.profiles.some((p) => p.id === profile);
/** The agents a channel can talk to: the Hermes profiles this OS has a key for (the same list Rooms offers). */
export const roster = (): Roster =>
  config.hermes.profiles.filter((p) => config.hermes.api && hermesKey(p.id) && !config.fleet.hide.includes(p.id.toLowerCase())).map((p) => ({ id: p.id, name: p.name }));
const agentName = (id: string) =>
  config.hermes.profiles.find((p) => p.id === id || p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);

// ── storage ──────────────────────────────────────────────
/** The one folder everything of Channels is in. Private to this module (server/index.ts registers it as such). */
export const DIR = join(DATA, "channels");
const disk = privateStore(DIR);
// the phone's badge as last counted (badge()); every write here drops it
let tally: { at: number; got: Tally } | null = null;
const INDEX = "channels.json", RATE = "rate.json";
const bookName = (id: string) => `${id}.json`, archName = (id: string, n: number) => `${id}.older-${n}.json`;
/** A file's JSON, or undefined when there's no such file. There but not safely readable: every door says so. */
function readJson(name: string): unknown {
  let text: string | null;
  try { text = disk.read(name); }
  catch (e: any) { console.error(`[channels] ${name} is there but can't be read (${e?.code ?? "not a plain file of the OS's own"}). Left as it is.`); throw bad(UNREADABLE, 503); }
  if (text === null) return undefined;
  try { return JSON.parse(text); }
  catch { console.error(`[channels] ${name} is there but isn't what Channels wrote. Left as it is.`); throw bad(UNREADABLE, 503); }
}
/** A file as it's written: these very bytes are what's saved and what's counted against the folder's size. */
const bytesOf = (data: unknown, space?: number) => Buffer.from(JSON.stringify(data, null, space), "utf8");
function writeBytes(name: string, buf: Buffer) {
  tally = null; // (what the phone's badge counts may have moved: badge())
  try { disk.write(name, buf); }
  catch (e: any) { console.error(`[channels] ${name} couldn't be saved (${e?.code ?? "error"}).`); throw bad(UNSAVED, 503); }
}
const writeJson = (name: string, data: unknown, space?: number) => writeBytes(name, bytesOf(data, space));
/** A file's own bytes as they are now (null: no such file), kept so they can be put back. */
function rawOf(name: string): Buffer | null {
  try { return disk.bytes(name); }
  catch (e: any) { console.error(`[channels] ${name} is there but can't be read (${e?.code ?? "not a plain file of the OS's own"}). Left as it is.`); throw bad(UNREADABLE, 503); }
}
/** A file put back as it was (its bytes, or gone when there was none). False, and said in the log, when it couldn't be. */
function putBack(name: string, was: Buffer | null) {
  tally = null;
  try { if (was) disk.write(name, was); else disk.remove(name); return true; }
  catch (e: any) { console.error(`[channels] ${name} couldn't be put back as it was (${e?.code ?? "error"}): it's ahead of the files saved with it.`); return false; }
}
const text = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
const stamp = (v: unknown) => v === null || (typeof v === "string" && !Number.isNaN(Date.parse(v)));
const place = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
function shaped(v: any): Store {
  if (!obj(v) || v.v !== 2 || !Array.isArray(v.sections) || !Array.isArray(v.channels)) throw new Error("shape");
  const sections = (v.sections as any[]).map((s): Section => {
    if (!obj(s) || !SEC_ID.test(String(s.id)) || !text(s.name, 200) || !Number.isFinite(s.order)) throw new Error("section");
    return { id: String(s.id), name: String(s.name), order: Number(s.order), ...(s.archived === true ? { archived: true } : {}) };
  });
  const ids = new Set(sections.map((s) => s.id));
  const channels = (v.channels as any[]).map((c): Kept => {
    if (!obj(c) || !CH_ID.test(String(c.id)) || !ids.has(String(c.sectionId)) || !SLUG.test(String(c.slug)) || !text(c.name, 200) || !text(c.description, 1000) || !Number.isFinite(c.order)) throw new Error("channel");
    return {
      id: String(c.id), sectionId: String(c.sectionId), slug: String(c.slug), name: String(c.name), description: String(c.description),
      defaultAgent: typeof c.defaultAgent === "string" && c.defaultAgent ? c.defaultAgent : null, project: typeof c.project === "string" && c.project ? c.project : null,
      autoReply: c.autoReply === true, archived: c.archived === true, order: Number(c.order),
      createdAt: typeof c.createdAt === "string" ? c.createdAt : iso(0),
      ...(Array.isArray(c.was) ? { was: (c.was as unknown[]).filter((x): x is string => typeof x === "string" && SLUG.test(x)).slice(-5) } : {}),
    };
  });
  if (new Set(channels.map((c) => c.id)).size !== channels.length || ids.size !== sections.length) throw new Error("ids");
  return { v: 2, sections, channels };
}
/** What an OS with no channels yet starts with: the owner's own layout on his OS, two plain sections anywhere else. Their
 *  agent (the first one configured) answers in #general; nobody answers in the rest until the owner says who. */
function seed(): Store {
  const agent = config.hermes.profiles[0]?.id ?? null, at = iso();
  const out: Store = { v: 2, sections: [], channels: [] };
  (STOCK ? STOCK_SEED : PLAIN_SEED).forEach((s, i) => {
    const sec: Section = { id: `sec-${hex(4)}`, name: s.name, order: i };
    out.sections.push(sec);
    s.channels.forEach((c, j) => out.channels.push({
      id: `ch-${hex(4)}`, sectionId: sec.id, slug: c.slug, name: c.name, description: c.description,
      defaultAgent: c.agent && agent ? agent : null, project: null, autoReply: !!(c.agent && agent), archived: false, order: j, createdAt: at,
    }));
  });
  return out;
}
// What's in memory is what was last saved, never ahead of it: a change builds the next store (or book), saves it, and
// only then is it the one every reader gets. Nothing reaches into these to change them in place.
let store: Store | null = null;
// A look writes nothing (the phone's Channels page, server/app-line/pages/channels.ts, reads through `look`). While one
// is going: an OS with no channels yet is shown none (the starting set is made by the OS's own Channels screen or an
// agent's channels.list, never by a look), a reply a restart left "coming" is shown as not finished without saving it
// so (the next read that isn't a look saves it, as it always has), Hermes' database isn't asked whether each linked
// chat can be written in (nothing is written from a look), the Crew list's marks are read as they are (chat-marks.ts
// `peek`: no starting point filed, no restored database started over, no room loaded), and the overview doesn't open
// the files of channels that are put away to say which channel holds each filed chat (the phone has no use for it).
// Every read is synchronous, so a look can't overlap another call. `until`: when a look stops waiting on a Hermes
// database that's busy (one wait for the whole look, however many databases it reads; the phone's page passes its own).
let looking = false, lookUntil = 0;
let opening = false, owed = false; // a channel read on a guess (feedAhead): a look, with what an open screen needs; `owed`: a save it left for the real open
const LOOK_WAIT_MS = 50;
export function look<T>(read: () => T, until = Date.now() + LOOK_WAIT_MS): T {
  if (looking) return read();
  looking = true;
  lookUntil = until;
  try { return read(); } finally { looking = false; }
}
function load(): Store {
  if (store) return store;
  const v = readJson(INDEX);
  if (v === undefined && looking) return { v: 2, sections: [], channels: [] };
  if (v === undefined) { const made = seed(); writeJson(INDEX, made, 1); return (store = made); } // the one time a starting set is made
  try { return (store = shaped(v)); }
  catch { console.error("[channels] channels.json is there but can't be read as channels. Left as it is."); throw bad(UNREADABLE, 503); }
}
function commitStore(next: Store) { writeJson(INDEX, next, 1); store = next; }

const books = new Map<string, Book>();
function post(p: any): ChannelPost {
  if (!obj(p) || !POST_ID.test(String(p.id)) || !stamp(p.at) || p.at === null || !["post", "thread", "filed"].includes(String(p.kind)) || !text(p.by, 100) || !text(p.body, 20_000)
    || !place(p.seq) || p.seq < 1) throw new Error("post");
  const ref = obj(p.threadRef) && typeof p.threadRef.profile === "string" && typeof p.threadRef.session === "string" ? { profile: p.threadRef.profile, session: p.threadRef.session } : undefined;
  const a = obj(p.answer) && ["working", "done", "failed", "stopped"].includes(String(p.answer.state)) ? { state: p.answer.state as Answer["state"], text: String(p.answer.text ?? ""), at: String(p.answer.at ?? p.at) } : undefined;
  return {
    id: String(p.id), at: String(p.at), kind: p.kind as ChannelPost["kind"], seq: p.seq, by: String(p.by), byName: typeof p.byName === "string" ? p.byName : String(p.by),
    ...(typeof p.title === "string" && p.title ? { title: p.title } : {}), body: String(p.body),
    links: Array.isArray(p.links) ? (p.links as any[]).filter((l) => obj(l) && typeof l.url === "string" && /^https?:\/\//i.test(l.url)).map((l) => ({ label: String(l.label ?? ""), url: String(l.url) })) : [],
    ...(p.needsYou === true ? { needsYou: true } : {}), ...(text(p.to, 100) && p.to ? { to: String(p.to) } : {}), ...(ref ? { threadRef: ref } : {}), ...(a ? { answer: a } : {}),
  };
}
function inOrder(posts: ChannelPost[]) {
  for (let i = 1; i < posts.length; i++) if (posts[i].seq <= posts[i - 1].seq) throw new Error("order");
  return posts;
}
function parseBook(v: unknown): Book {
  if (!obj(v) || v.v !== 2 || !Array.isArray(v.posts)) throw new Error("shape");
  const posts = inOrder((v.posts as unknown[]).map(post));
  const archives = (Array.isArray(v.archives) ? (v.archives as any[]) : []).map((a): Arch => {
    if (!obj(a) || !place(a.n) || a.n < 1 || !place(a.first) || !place(a.last) || !place(a.count) || !place(a.agents) || !place(a.needs)) throw new Error("archive");
    return { n: a.n, first: a.first, last: a.last, count: a.count, agents: a.agents, needs: a.needs };
  });
  for (let i = 1; i < archives.length; i++) if (archives[i].n <= archives[i - 1].n || archives[i].first <= archives[i - 1].last) throw new Error("archives");
  const top = Math.max(posts.at(-1)?.seq ?? 0, archives.at(-1)?.last ?? 0);
  if (posts.length && archives.length && posts[0].seq <= archives.at(-1)!.last) throw new Error("overlap");
  const next = place(v.next) && v.next > top ? v.next : top + 1;
  const links = (Array.isArray(v.links) ? (v.links as any[]) : []).flatMap((l): Link[] =>
    obj(l) && known(l.profile) && typeof l.session === "string" && SESSION.test(l.session) && place(l.n) && l.n > 0 ? [{ profile: l.profile, session: l.session, n: l.n, ...(place(l.filed) ? { filed: l.filed } : {}) }] : []);
  return { next, read: place(v.read) ? Math.min(v.read, next - 1) : 0, readAt: stamp(v.readAt) ? ((v.readAt as string | null) ?? null) : null,
    activity: stamp(v.activity) ? ((v.activity as string | null) ?? null) : null, archives, links, posts };
}
const EMPTY: Book = { next: 1, read: 0, readAt: null, activity: null, archives: [], links: [], posts: [] };
function book(id: string): Book {
  const had = books.get(id);
  if (had) return had;
  const v = readJson(bookName(id));
  let b = EMPTY;
  if (v !== undefined) {
    try { b = parseBook(v); }
    catch { console.error(`[channels] ${bookName(id)} is there but can't be read as a channel's posts. Left as it is.`); throw bad(UNREADABLE, 503); }
    // a reply the OS was reading when it stopped: it never heard the end (true whether or not that can be saved now)
    if (b.posts.some((p) => p.answer?.state === "working")) {
      b = { ...b, posts: b.posts.map((p) => (p.answer?.state === "working" ? { ...p, answer: { ...p.answer, state: "failed" as const } } : p)) };
      if (looking) { owed = true; return b; } // (not kept either: the next read that isn't a look saves it)
      try { writeJson(bookName(id), { v: 2, ...b }); } catch {}
    }
  }
  books.set(id, b);
  return b;
}
const bookBytes = (b: Book) => bytesOf({ v: 2, ...b });
const archBytes = (id: string, n: number, posts: ChannelPost[]) => bytesOf({ v: 2, channel: id, n, posts });
function commitBook(id: string, next: Book, buf: Buffer = bookBytes(next)) { writeBytes(bookName(id), buf); books.set(id, next); }
// the posts a reply is being read for, from here (a reply nobody is reading any more never heard its end)
const replying = new Set<string>();
// the files of older posts, as read (the last few asked for: "Show earlier posts" walks back through them)
const archived = new Map<string, ChannelPost[]>();
function archive(id: string, n: number): ChannelPost[] {
  const key = `${id}:${n}`, had = archived.get(key);
  if (had) { archived.delete(key); archived.set(key, had); return had; }
  const v = readJson(archName(id, n));
  let posts: ChannelPost[];
  try { if (!obj(v) || !Array.isArray(v.posts)) throw new Error("shape"); posts = inOrder((v.posts as unknown[]).map(post)); }
  catch { console.error(`[channels] ${archName(id, n)} can't be read as a channel's older posts. Left as it is.`); throw bad(UNREADABLE, 503); }
  // a reply still marked as coming that nobody here is reading (the OS stopped, or its end couldn't be saved): it didn't finish
  posts = posts.map((p) => (p.answer?.state === "working" && !replying.has(p.id) ? { ...p, answer: { ...p.answer, state: "failed" as const } } : p));
  archived.set(key, posts);
  if (archived.size > 4) archived.delete(archived.keys().next().value!);
  return posts;
}
const forget = (id: string, n: number) => archived.delete(`${id}:${n}`);
/** A file of older posts taken away again (one this save made, whose live file then couldn't be saved). */
function dropArchive(id: string, n: number) {
  putBack(archName(id, n), null);
  forget(id, n);
}
/** A file of older posts written again, and with it the live file when that changes too (`next`): both, or neither.
 *  The older file goes first; if the live file then can't be saved, the older file gets back the very bytes it had. */
function rewriteArchive(id: string, n: number, posts: ChannelPost[], next: Book | null) {
  const name = archName(id, n), was = next ? rawOf(name) : null;
  writeBytes(name, archBytes(id, n, posts));
  forget(id, n);
  if (!next) return;
  try { commitBook(id, next); }
  catch (e) { putBack(name, was); forget(id, n); throw e; }
}
const archOf = (n: number, posts: ChannelPost[], was?: Arch): Arch => ({
  n, first: posts[0]?.seq ?? was?.first ?? 0, last: posts.at(-1)?.seq ?? was?.last ?? 0, count: posts.length,
  agents: posts.filter((p) => p.by !== "owner").length, needs: posts.filter((p) => p.by !== "owner" && p.needsYou).length,
});
/** A book as it will be saved: its own bytes, and the files of older posts that go with it. One that has grown past
 *  MAX_POSTS, or past BOOK_BYTES as written, has its oldest posts moved out: the newest stay (KEEP_POSTS of them at
 *  most, and no more than fit in KEEP_BYTES), the rest go to files of their own under the next numbers, each cut at
 *  BOOK_BYTES, and the book names those files. Nothing is dropped, and what the channel links (its chats, its filed
 *  cards) stays in the book. Nothing is written here: the bytes are exactly what a save would write. */
type Older = { n: number; posts: ChannelPost[]; buf: Buffer };
function planned(id: string, b: Book): { book: Book; buf: Buffer; older: Older[] } {
  const buf = bookBytes(b);
  if (b.posts.length <= MAX_POSTS && buf.length <= BOOK_BYTES) return { book: b, buf, older: [] };
  const size = (p: ChannelPost) => Buffer.byteLength(JSON.stringify(p)) + 1; // (and the comma after it)
  const most = b.posts.length > MAX_POSTS ? KEEP_POSTS : b.posts.length;
  let keep = 0, held = 0;
  for (let i = b.posts.length - 1; i >= 0 && keep < most; i--, keep++) { const s = size(b.posts[i]); if (keep > 0 && held + s > KEEP_BYTES) break; held += s; }
  const cut = b.posts.length - keep, older: Older[] = [];
  if (cut <= 0) return { book: b, buf, older }; // (its size isn't its posts': nothing to move)
  for (let from = 0, n = b.archives.at(-1)?.n ?? 0; from < cut;) {
    let to = from, sum = 128; // (the file's own wrapping)
    for (; to < cut; to++) { const s = size(b.posts[to]); if (to > from && sum + s > BOOK_BYTES) break; sum += s; }
    const posts = b.posts.slice(from, to);
    older.push({ n: ++n, posts, buf: archBytes(id, n, posts) });
    from = to;
  }
  const book: Book = { ...b, posts: b.posts.slice(cut), archives: [...b.archives, ...older.map((o) => archOf(o.n, o.posts))] };
  return { book, buf: bookBytes(book), older };
}
/** A channel's posts from the newest back: the live ones, then each older file (opened only when the walk gets there).
 *  `under`: only the posts before that place. */
function* back(id: string, under = Infinity): Generator<ChannelPost> {
  const b = book(id);
  for (let i = b.posts.length - 1; i >= 0; i--) if (b.posts[i].seq < under) yield b.posts[i];
  for (let a = b.archives.length - 1; a >= 0; a--) {
    if (b.archives[a].first >= under || !b.archives[a].count) continue;
    const posts = archive(id, b.archives[a].n);
    for (let i = posts.length - 1; i >= 0; i--) if (posts[i].seq < under) yield posts[i];
  }
}
/** Where one post is: in the live file (`n` null) or in an older one. */
function locate(id: string, match: (p: ChannelPost) => boolean): { p: ChannelPost; n: number | null; i: number } | null {
  const b = book(id), i = b.posts.findIndex(match);
  if (i >= 0) return { p: b.posts[i], n: null, i };
  for (let a = b.archives.length - 1; a >= 0; a--) {
    if (!b.archives[a].count) continue;
    const j = archive(id, b.archives[a].n).findIndex(match);
    if (j >= 0) return { p: archive(id, b.archives[a].n)[j], n: b.archives[a].n, i: j };
  }
  return null;
}
// the chats a channel links, kept with the book so they outlive the posts' move to an older file
function withRef(links: Link[], ref: ThreadRef, filed?: number): Link[] {
  const key = threadKey(ref), at = links.findIndex((l) => threadKey(l) === key);
  if (at < 0) return [...links, { profile: ref.profile, session: ref.session, n: 1, ...(filed !== undefined ? { filed } : {}) }];
  return links.map((l, i) => (i === at ? { ...l, n: l.n + 1, ...(filed !== undefined ? { filed } : {}) } : l));
}
function withoutRef(links: Link[], p: ChannelPost): Link[] {
  if (!p.threadRef) return links;
  const key = threadKey(p.threadRef);
  return links.flatMap((l) => {
    if (threadKey(l) !== key) return [l];
    const { filed, ...rest } = l, keepFiled = filed !== undefined && filed !== p.seq;
    return l.n <= 1 ? [] : [{ ...rest, n: l.n - 1, ...(keepFiled ? { filed } : {}) }];
  });
}

// ── telling the open tabs (the Crew view listens: src/views/channels.tsx) ──
const inCrew = (w: string) => w === "agents" || w.startsWith("comms:") || w.startsWith("channel:");
const pending = new Map<string, ReturnType<typeof setTimeout>>();
function told(channel: string) {
  if (pending.has(channel)) return;
  const t = setTimeout(() => { pending.delete(channel); tell(inCrew, "channels", { channel }, true); }, 250); // the owner's tabs alone
  t.unref?.();
  pending.set(channel, t);
}

// ── reading ──────────────────────────────────────────────
const byOrder = <T extends { order: number; name: string }>(a: T, b: T) => a.order - b.order || a.name.localeCompare(b.name);
/** Put away: archived itself, or in a section that is. (A section's archive is its own: bringing the section back brings
 *  back the channels that weren't archived one by one, and leaves the ones that were.) */
const away = (s: Store, c: Kept) => c.archived || !!s.sections.find((x) => x.id === c.sectionId)?.archived;
function find(ref: string, o: { agents?: boolean } = {}): Kept {
  const s = load(), key = ref.trim().replace(/^#/, "").toLowerCase();
  // an agent's address: the slug, or one a channel used to have (kept for that channel, archived or not: nobody else gets it)
  const hit = s.channels.find((c) => c.id === key) ?? (o.agents ? s.channels.find((c) => c.slug === key) ?? s.channels.find((c) => c.was?.includes(key)) : undefined);
  if (!hit) {
    const open = s.channels.filter((c) => !away(s, c)).map((c) => `#${c.slug}`);
    throw bad(o.agents ? `There's no channel "${ref.slice(0, 60)}". The channels are: ${open.join(", ") || "none yet"}` : "That channel isn't there any more.", 404);
  }
  return hit;
}
/** One read of the Crew list's marks for every linked chat asked about (none linked, or no Crew: never read). */
function states(): (r: ThreadRef) => ThreadState {
  let marks: ReturnType<typeof chatMarks.marks> | null | undefined;
  return (r) => {
    if (marks === undefined) { try { marks = features.on("crew") ? (looking ? chatMarks.peek(Date.now(), lookUntil) : chatMarks.marks()) : null; } catch { marks = null; } }
    const of = marks?.chats[r.profile], st = of && Object.hasOwn(of, r.session) ? of[r.session] : undefined;
    return { ...(st?.mark ? { mark: st.mark } : {}), ...(st?.done ? { done: true as const } : {}) };
  };
}
/** Whether a linked chat can be written in from here, on the word of Hermes' own database and nothing less.
 *  `writable`: it was read, has the chat, and the chat started in the OS. `readOnly`: it came in from Discord or a
 *  schedule, or (`gone`) Hermes no longer has it: a link to open and nothing more. None of them: nobody can say right
 *  now (no database, or it's locked or can't be read), and until someone can, nothing is sent into that chat and no
 *  Reply is offered for it. */
function access(r: ThreadRef): Pick<ThreadState, "writable" | "readOnly" | "gone"> {
  const w = features.on("crew") && known(r.profile) ? comms.chatWritable(r.profile, r.session) : "unknown";
  return w === "yes" ? { writable: true } : w === "gone" ? { readOnly: true, gone: true } : w === "elsewhere" ? { readOnly: true } : {};
}
const UNCHECKED = (profile: string, where: string) =>
  bad(`${agentName(profile)}'s chats can't be checked on your OS right now, so nothing was sent into ${where}. Try again in a moment, or start a new thread.`, 503);
/** The agents' posts past the place the owner has read, in the live file and any older one that reaches past it. */
function fresh(id: string) {
  const b = book(id);
  let unread = 0, needs = 0;
  const count = (p: ChannelPost) => { if (p.seq > b.read && p.by !== "owner") { unread++; if (p.needsYou) needs++; } };
  for (let i = b.posts.length - 1; i >= 0 && b.posts[i].seq > b.read; i--) count(b.posts[i]);
  for (let a = b.archives.length - 1; a >= 0 && b.archives[a].last > b.read; a--) {
    const m = b.archives[a];
    if (m.first > b.read) { unread += m.agents; needs += m.needs; } else archive(id, m.n).forEach(count);
  }
  return { unread, needs };
}
function shown(c: Kept): Channel {
  const { was: _was, ...rest } = c, b = book(c.id);
  return { ...rest, lastActivity: b.activity, lastReadAt: b.readAt, readSeq: b.read };
}
function row(c: Kept, state: (r: ThreadRef) => ThreadState): ChannelRow {
  const b = book(c.id), f = fresh(c.id);
  let unread = f.unread, needsYou = f.needs;
  for (const l of b.links) { const m = state(l).mark; if (m === "new" || m === "needs") unread++; if (m === "needs") needsYou++; }
  return { ...shown(c), unread, needsYou, threads: b.links.length };
}
export function overview(o: { archived?: boolean } = {}): Overview {
  const s = load(), state = states();
  const sections = s.sections.filter((x) => o.archived || !x.archived).sort(byOrder);
  // in the order they're listed: section by section, then each section's own order
  const at = new Map(s.sections.slice().sort(byOrder).map((x, i) => [x.id, i]));
  const kept = s.channels.filter((c) => o.archived || !away(s, c)).sort((a, b) => (at.get(a.sectionId) ?? 0) - (at.get(b.sectionId) ?? 0) || byOrder(a, b));
  const channels = kept.map((c) => row(c, state)), filed: Record<string, string> = {};
  let unread = 0, needsYou = 0, postsNeedYou = 0;
  kept.forEach((c, i) => { if (!away(s, c)) { unread += channels[i].unread; needsYou += channels[i].needsYou; if (channels[i].needsYou) postsNeedYou += fresh(c.id).needs; } });
  if (!looking) for (const c of s.channels) for (const l of book(c.id).links) if (l.filed !== undefined) filed[threadKey(l)] = c.id;
  return { sections, channels, agents: roster(), unread, needsYou, postsNeedYou, filed };
}

// ── the phone's badge ───────────────────────────────────
export type Tally = { channels: number; unread: number; needsYou: number };
/** What the phone's OS tab says of Channels, asked each time the tab is drawn: how many channels are open, what's
 *  unread and what needs the owner across them, as the overview counts it. Read through a look (it writes nothing),
 *  from the open channels alone (a channel or section put away is never opened for it), and kept until a file here is
 *  saved or a Crew chat's record or Working mark changes, BADGE_MS at most (a chat's new reply lands in Hermes'
 *  database, which tells nobody). */
export function badge(): Tally {
  const now = Date.now();
  if (tally && now - tally.at < BADGE_MS) return tally.got;
  const got = look((): Tally => {
    const s = load(), state = states(), open = s.channels.filter((c) => !away(s, c));
    let unread = 0, needsYou = 0;
    for (const c of open) { const r = row(c, state); unread += r.unread; needsYou += r.needsYou; }
    return { channels: open.length, unread, needsYou };
  });
  tally = { at: now, got };
  return got;
}
const BADGE_MS = 15_000;
chatFiling.onChange(() => { tally = null; });
chatActivity.onChange(() => { tally = null; });
/** A channel's posts, oldest first. Plain: the newest `limit`. `before`: the `limit` before that place ("Show earlier
 *  posts", through the older files too). `since`: every post from that place on (what an open channel holds, read again
 *  whole, so a refresh never leaves a hole however many posts came in between), the newest FEED_SINCE_MAX at most. */
export function feed(id: string, o: { before?: number; since?: number; limit?: number } = {}): Feed {
  const c = find(id), s = load(), state = states();
  const limit = Math.min(200, Math.max(1, Math.floor(o.limit || 60))), posts: ChannelPost[] = [];
  let more = false;
  if (o.since !== undefined) {
    for (const p of back(c.id)) { if (p.seq < o.since || posts.length >= FEED_SINCE_MAX) { more = true; break; } posts.push(p); }
  } else {
    for (const p of back(c.id, o.before)) { if (posts.length >= limit) { more = true; break; } posts.push(p); }
  }
  posts.reverse();
  const threads: Record<string, ThreadState> = {};
  for (const p of posts) if (p.threadRef && !threads[threadKey(p.threadRef)]) threads[threadKey(p.threadRef)] = { ...state(p.threadRef), ...(looking && !opening ? {} : access(p.threadRef)) };
  return { channel: row(c, state), section: s.sections.find((x) => x.id === c.sectionId) ?? null, posts: posts.map(sendable), more, threads };
}
/** A channel's newest posts asked for on a guess, before it's opened (src/lib/chat-ahead.ts): the same answer as an
 *  open's, read through a look, so nothing is written. `owed`: the real open has something to save first, so this answer
 *  can't stand in for it. */
export function feedAhead(id: string): { feed: Feed; owed: boolean } {
  opening = true; owed = false;
  try { const feed_ = look(() => feed(id)); return { feed: feed_, owed }; } finally { opening = false; owed = false; }
}
/** What's waiting across every channel: the unread posts (newest first, five a channel) and the linked chats with
 *  something new, the channels that need the owner first. */
export function catchUp(): CatchUp {
  const s = load(), state = states(), out: CatchUpRow[] = [];
  for (const c of s.channels.filter((x) => !away(s, x))) {
    const r = row(c, state);
    if (!r.unread && !r.needsYou) continue;
    const b = book(c.id), posts: CatchUpRow["posts"] = [];
    for (const p of back(c.id)) {
      if (p.seq <= b.read || posts.length >= 5) break;
      if (p.by !== "owner") posts.push({ id: p.id, at: p.at, by: p.by, byName: p.byName, title: p.title ?? "", text: firstLine(p.body, 200), needsYou: !!p.needsYou });
    }
    const threads = b.links.flatMap((l) => { const m = state(l).mark; return m === "new" || m === "needs" ? [{ profile: l.profile, session: l.session, mark: m }] : []; });
    out.push({ id: c.id, slug: c.slug, name: c.name, section: s.sections.find((x) => x.id === c.sectionId)?.name ?? "", unread: r.unread, needsYou: r.needsYou, posts, threads });
  }
  const last = (id: string) => book(id).activity ?? "";
  out.sort((a, b) => Number(b.needsYou > 0) - Number(a.needsYou > 0) || last(b.id).localeCompare(last(a.id)));
  return { unread: out.reduce((n, c) => n + c.unread, 0), needsYou: out.reduce((n, c) => n + c.needsYou, 0), channels: out };
}

// what Updates shows of a channel: an agent's own posts (a chat started from a channel is in the chats)
const isUpdate = (p: ChannelPost) => p.by !== "owner" && !p.threadRef;
/** One channel on the way down its posts: the next one to show (`head`), or none in hand and a file of older ones still
 *  to open (`a`). Nothing still to come is newer than `top`. */
type Lane = { c: Kept; read: number; under: number; list: readonly ChannelPost[]; i: number; a: number; top: string; head: ChannelPost | null; /** only what needs the owner and hasn't been read */ needs: boolean };
const laneOf = (c: Kept, under: number | undefined, needs = false): Lane => { const b = book(c.id); return step({ c, read: b.read, under: under ?? b.next, list: b.posts, i: b.posts.length - 1, a: b.archives.length - 1, top: "9", head: null, needs }); };
const left = (l: Lane) => !!l.head || l.a >= 0;
function step(l: Lane): Lane {
  for (l.head = null; l.i >= 0 && !l.head; l.i--) { const p = l.list[l.i]; l.top = p.at; if (p.seq < l.under && isUpdate(p) && (!l.needs || (p.needsYou && p.seq > l.read))) l.head = p; }
  // (a file with nothing of an agent's in it is passed over unopened: the book knows)
  const files = book(l.c.id).archives;
  if (!l.head) while (l.a >= 0 && (!files[l.a].agents || files[l.a].first >= l.under || (l.needs && (!files[l.a].needs || files[l.a].last <= l.read)))) l.a--;
  return l;
}
/** The newest `limit` across the lanes, which are left where that stopped. A file of older posts is opened only when
 *  nothing newer is left anywhere, so never more of them than posts asked for and one a channel. */
function newest(lanes: Lane[], limit: number): Update[] {
  const at = (l: Lane) => l.head?.at ?? l.top, posts: Update[] = [];
  while (posts.length < limit) {
    let l: Lane | null = null;
    for (const x of lanes) if (left(x) && (!l || at(x) > at(l))) l = x;
    if (!l) break;
    if (l.head) { posts.push({ ...sendable(l.head), channel: l.c.id, source: l.c.name, fresh: l.head.seq > l.read }); l.under = l.head.seq; }
    else { l.list = archive(l.c.id, book(l.c.id).archives[l.a--].n); l.i = l.list.length - 1; }
    step(l);
  }
  return posts;
}
const WAITING = 20;
/** Crew → Updates: what the agents posted in every open channel, together, newest first. `next` (from the page before)
 *  goes on from there: each channel's place, so nothing is said twice or skipped. A file of older posts is opened only
 *  when nothing newer is left anywhere. The sources are the channels an agent has posted in. The first page also has
 *  every post the owner hasn't seen that says it needs them, however far down it is. */
export function updates(o: { next?: string; limit?: number; channel?: string } = {}): Updates {
  const s = load(), limit = Math.min(100, Math.max(1, Math.floor(o.limit || 40))), open = s.channels.filter((x) => !away(s, x));
  const from = o.next === undefined ? null : new Map(o.next.split(",").flatMap((x) => { const m = /^(ch-[0-9a-f]{8})\.(\d{1,15})$/.exec(x); return m ? [[m[1], Number(m[2])] as const] : []; }));
  const wanted = open.filter((c) => (!o.channel || o.channel === c.id) && (!from || from.has(c.id)));
  const lanes = wanted.map((c) => laneOf(c, from?.get(c.id))), posts = newest(lanes, limit);
  const more = lanes.filter(left), tops: Record<string, number> = {};
  if (!from) for (const { c, read } of lanes) if (book(c.id).next - 1 > read) tops[c.id] = book(c.id).next - 1;
  const needs = from ? [] : newest(wanted.map((c) => laneOf(c, undefined, true)), WAITING);
  return { posts, next: more.length ? more.map((l) => `${l.c.id}.${l.under}`).join(",") : null, tops, needs,
    sources: open.filter((c) => { const b = book(c.id); return b.posts.some(isUpdate) || b.archives.some((a) => a.agents > 0); }).map((c) => ({ id: c.id, name: c.name })) };
}
/** Looked at on Updates. `seen`: the places of the posts that were on the page, by channel: a channel is read up through
 *  them, and stops at the first one that wasn't there. `upTo`: the owner's own Mark All Read, up to the newest post the
 *  page knew of. A place nobody has posted in is never read ahead, and nothing is ever unread again. Its linked chats
 *  keep their own marks. */
export function seen(input: any): { ok: true } {
  const shown = obj(input?.seen) ? input.seen : {}, upTo = obj(input?.upTo) ? input.upTo : {};
  for (const id of new Set([...Object.keys(shown), ...Object.keys(upTo)])) {
    const c = CH_ID.test(id) ? load().channels.find((x) => x.id === id) : undefined;
    if (!c) continue;
    const b = book(id), all = Number.isSafeInteger(upTo[id]) ? Math.min(upTo[id], b.next - 1) : 0;
    const read = Math.max(all, Array.isArray(shown[id]) ? through(id, new Set(shown[id])) : 0);
    if (read <= b.read) continue;
    commitBook(id, { ...b, read, readAt: iso() });
    told(id);
  }
  return { ok: true };
}
/** How far a channel is read when the posts at these places were seen: from the oldest unread one up. */
function through(id: string, on: ReadonlySet<unknown>): number {
  const b = book(id);
  let read = b.read;
  const go = (list: readonly ChannelPost[]) => list.every((p) => { if (p.seq <= b.read || !isUpdate(p)) return true; if (!on.has(p.seq)) return false; read = p.seq; return true; });
  for (const a of b.archives) if (a.agents && a.last > b.read && !go(archive(id, a.n))) return read;
  go(b.posts);
  return read;
}

// ── read and unread ──────────────────────────────────────
type ChatsRead = { threads: number; skipped: number; agents: Set<string> };
/** A channel's linked chats read. `upTo`: each agent's newest message id as the list on screen had it (the Crew list's
 *  own rule: a chat is read up to what was shown, never past it). Every chat with a reply the owner hasn't read is read,
 *  whatever word it shows now (one still Working with an older unread reply too). A chat that couldn't be (its agent's
 *  list can't be read just now, or the page had no reading for that agent) is counted and its agent named, never passed
 *  over in silence. */
function readChats(c: Kept, upTo: unknown, out: ChatsRead) {
  if (!features.on("crew")) return;
  const tops = obj(upTo) ? upTo : {}, by = new Map<string, string[]>();
  for (const l of book(c.id).links) if (known(l.profile)) by.set(l.profile, [...(by.get(l.profile) ?? []), l.session]);
  for (const [profile, sessions] of by) {
    const name = agentName(profile);
    let all: ReturnType<typeof chatMarks.statesWithin>;
    try { all = chatMarks.statesWithin(profile, 2000); } catch { all = null; }
    if (!all) { if (existsSync(comms.stateDb(profile))) { out.skipped += sessions.length; out.agents.add(name); } continue; } // (no database: no chats to read)
    const to = Object.hasOwn(tops, profile) ? tops[profile] : undefined, can = Number.isSafeInteger(to) && (to as number) >= 0;
    for (const session of sessions) {
      let t = all.get(session);
      if (!t) { try { t = all.get(chatMarks.rootOf(profile, session)); } catch {} }
      if (!t || !t.eligible || t.unread <= 0) continue;
      if (!can) { out.skipped++; out.agents.add(name); continue; }
      try { chatMarks.read(profile, session, to as number); out.threads++; } catch { out.skipped++; out.agents.add(name); }
    }
  }
}
/** A channel read to its newest post (saved before it counts as read). */
function readPosts(c: Kept, at: string) {
  const b = book(c.id);
  if (b.read === b.next - 1 && b.readAt) return false;
  commitBook(c.id, { ...b, read: b.next - 1, readAt: at });
  return true;
}
const readResult = (r: ChatsRead, channels?: number): ReadResult => ({ ok: true, ...(channels === undefined ? {} : { channels }), threads: r.threads, skipped: r.skipped, skippedAgents: [...r.agents] });
export function markRead(id: string, input: any): ReadResult {
  const c = find(id), r: ChatsRead = { threads: 0, skipped: 0, agents: new Set() };
  readPosts(c, iso());
  readChats(c, input?.upTo, r);
  told(c.id);
  return readResult(r);
}
export function markAllRead(input: any): ReadResult {
  const s = load(), at = iso(), r: ChatsRead = { threads: 0, skipped: 0, agents: new Set() };
  let channels = 0;
  for (const c of s.channels.filter((x) => !away(s, x))) {
    const had = r.threads, moved = readPosts(c, at);
    readChats(c, input?.upTo, r);
    if (moved || r.threads > had) channels++;
  }
  told("*");
  return readResult(r, channels);
}

// ── the owner's sections and channels ────────────────────
function sectionOf(id: unknown): Section {
  const sec = typeof id === "string" ? load().sections.find((x) => x.id === id) : undefined;
  if (!sec) throw bad("That section isn't there any more.", 404);
  return sec;
}
function named(v: unknown, what: string) {
  const name = oneLine(v, LIMITS.name, `${what}'s name`).replace(/^#+\s*/, "");
  if (!name) throw bad(`Give the ${what.toLowerCase()} a name.`);
  if (markupProblem(name)) throw bad(`A ${what.toLowerCase()}'s name is plain words.`);
  return name;
}
export function addSection(input: any): Section {
  const s = load(), name = named(input?.name, "Section");
  if (s.sections.filter((x) => !x.archived).length >= LIMITS.sections) throw bad(`That's ${LIMITS.sections} sections already. Archive one first.`, 409);
  const sec: Section = { id: `sec-${hex(4)}`, name, order: Math.max(-1, ...s.sections.map((x) => x.order)) + 1 };
  commitStore({ ...s, sections: [...s.sections, sec] });
  told("*");
  return sec;
}
/** A section renamed, archived or brought back. Archiving it puts its channels away with it and changes none of them:
 *  one archived on its own before stays archived when the section comes back, and an empty section comes back too. */
export function editSection(id: string, input: any): Section {
  const s = load(), was = sectionOf(id);
  if (!obj(input)) throw bad("Nothing to change.");
  const { archived: _archived, ...rest } = was;
  let next: Section = { ...was };
  if (input.name !== undefined) next = { ...next, name: named(input.name, "Section") };
  if (input.archived !== undefined) {
    if (typeof input.archived !== "boolean") throw bad("archived is true or false");
    next = input.archived ? { ...next, archived: true } : { ...rest, name: next.name };
  }
  commitStore({ ...s, sections: s.sections.map((x) => (x.id === was.id ? next : x)) });
  told("*");
  return next;
}
/** The sections in the order given (ids left out keep their place after the ones named). */
export function orderSections(input: any) {
  const s = load(), ids = Array.isArray(input?.ids) ? (input.ids as unknown[]).filter((x): x is string => typeof x === "string") : null;
  if (!ids || new Set(ids).size !== ids.length || ids.some((id) => !s.sections.some((x) => x.id === id))) throw bad("Say the order as the sections' ids.");
  const order = [...ids, ...s.sections.filter((x) => !ids.includes(x.id)).sort(byOrder).map((x) => x.id)];
  commitStore({ ...s, sections: s.sections.map((x) => ({ ...x, order: order.indexOf(x.id) })) });
  told("*");
  return { ok: true };
}

/** An address nobody has: not another channel's, archived or not, and not one another channel used to have (a job
 *  still posting to an old name must keep reaching the channel it meant, never a new one that took the name). */
function freeSlug(name: string, except?: string) {
  const s = load(), base = slugOf(name) || `channel-${hex(2)}`;
  const taken = (slug: string) => s.channels.some((c) => c.id !== except && (c.slug === slug || !!c.was?.includes(slug)));
  if (!taken(base)) return base;
  for (let n = 2; n < 1000; n++) { const next = `${base.slice(0, LIMITS.slug - String(n).length - 1)}-${n}`; if (!taken(next)) return next; }
  return `channel-${hex(3)}`;
}
function agentFor(v: unknown): string | null {
  if (v === null || v === "" || v === undefined) return null;
  if (!known(v)) throw bad(`Pick one of your agents: ${config.hermes.profiles.map((p) => p.name).join(", ") || "there are none set up yet"}.`);
  return v;
}
function projectFor(v: unknown): string | null {
  if (v === null || v === "" || v === undefined) return null;
  if (typeof v !== "string" || !projects.ID.test(v)) throw bad("That isn't one of your projects.");
  let there = false;
  try { there = features.on("projects") && !!projects.find(v); } catch { there = false; }
  if (!there) throw bad("That isn't one of your projects.");
  return v;
}
const description = (v: unknown) => { const d = oneLine(v, LIMITS.description, "The description"); if (markupProblem(d)) throw bad("A channel's description is plain words."); return d; };
export function addChannel(input: any): Channel {
  const s = load(), sec = sectionOf(input?.sectionId);
  if (sec.archived) throw bad("That section is archived. Bring it back first.", 409);
  if (s.channels.filter((c) => !away(s, c)).length >= LIMITS.channels) throw bad(`That's ${LIMITS.channels} channels already. Archive one first.`, 409);
  const name = named(input?.name, "Channel"), agent = agentFor(input?.defaultAgent);
  const c: Kept = {
    id: `ch-${hex(4)}`, sectionId: sec.id, slug: freeSlug(name), name, description: input?.description === undefined ? "" : description(input.description),
    defaultAgent: agent, project: projectFor(input?.project), autoReply: !!agent && input?.autoReply !== false, archived: false,
    order: Math.max(-1, ...s.channels.filter((x) => x.sectionId === sec.id).map((x) => x.order)) + 1, createdAt: iso(),
  };
  commitStore({ ...s, channels: [...s.channels, c] });
  told(c.id);
  return shown(c);
}
/** Every part of the change is checked on a copy first: a patch that's refused part-way changes nothing. */
export function editChannel(id: string, input: any): Channel {
  const s = load(), was = find(id);
  if (!obj(input)) throw bad("Nothing to change.");
  let c: Kept = { ...was };
  if (input.name !== undefined) {
    const name = named(input.name, "Channel"), slug = freeSlug(name, c.id);
    // the old address still finds it
    if (slug !== c.slug) c = { ...c, was: [...(c.was ?? []).filter((x) => x !== slug), c.slug].slice(-5), slug };
    c = { ...c, name };
  }
  if (input.description !== undefined) c = { ...c, description: description(input.description) };
  if (input.defaultAgent !== undefined) { const agent = agentFor(input.defaultAgent); c = { ...c, defaultAgent: agent, autoReply: agent ? c.autoReply : false }; }
  if (input.autoReply !== undefined) {
    if (typeof input.autoReply !== "boolean") throw bad("autoReply is true or false");
    if (input.autoReply && !c.defaultAgent) throw bad("Pick who answers here first.");
    c = { ...c, autoReply: input.autoReply };
  }
  if (input.project !== undefined) c = { ...c, project: projectFor(input.project) };
  if (input.sectionId !== undefined && input.sectionId !== c.sectionId) {
    const sec = sectionOf(input.sectionId);
    if (sec.archived) throw bad("That section is archived. Bring it back first.", 409);
    c = { ...c, sectionId: sec.id, order: Math.max(-1, ...s.channels.filter((x) => x.sectionId === sec.id && x.id !== c.id).map((x) => x.order)) + 1 };
  }
  if (input.archived !== undefined) {
    if (typeof input.archived !== "boolean") throw bad("archived is true or false");
    if (!input.archived && sectionOf(c.sectionId).archived) throw bad("Its section is archived. Bring the section back first.", 409);
    c = { ...c, archived: input.archived };
  }
  commitStore({ ...s, channels: s.channels.map((x) => (x.id === was.id ? c : x)) });
  told(c.id);
  return shown(c);
}
/** One section's channels in the order given; a channel named from another section moves into this one. */
export function orderChannels(input: any) {
  const s = load(), sec = sectionOf(input?.sectionId), ids = Array.isArray(input?.ids) ? (input.ids as unknown[]).filter((x): x is string => typeof x === "string") : null;
  if (!ids || new Set(ids).size !== ids.length || ids.some((id) => !s.channels.some((c) => c.id === id))) throw bad("Say the order as the channels' ids.");
  if (sec.archived) throw bad("That section is archived. Bring it back first.", 409);
  const order = [...ids, ...s.channels.filter((c) => c.sectionId === sec.id && !ids.includes(c.id)).sort(byOrder).map((c) => c.id)];
  commitStore({ ...s, channels: s.channels.map((c) => (order.includes(c.id) ? { ...c, sectionId: sec.id, order: order.indexOf(c.id) } : c)) });
  told("*");
  return { ok: true };
}

// ── posting ──────────────────────────────────────────────
function open(id: string, o: { agents?: boolean } = {}) {
  const c = find(id, o);
  if (away(load(), c)) throw bad(o.agents ? `#${c.slug} is archived. Pick another channel (channels.list).` : "That channel is archived. Bring it back to post in it.", 409);
  return c;
}
// Room set aside for the first messages under way: each one's post names its chat only once Hermes has made it, after
// the post was let in, so what that adds (the chat in the post, and in the channel's list of linked chats, at the
// longest a session id can be) is set aside as the post is saved, and given back once it's saved or the reply ends.
const held = new Map<string, number>();
const holding = (except?: string) => { let n = 0; for (const [id, bytes] of held) if (id !== except) n += bytes; return n; };
const refBytes = (profile: string) => 2 * Buffer.byteLength(JSON.stringify({ threadRef: { profile, session: "x".repeat(200) }, n: Number.MAX_SAFE_INTEGER, filed: Number.MAX_SAFE_INTEGER })) + 16;
/** put()'s (and change()'s) `fits` for a save that may not take the folder past QUOTA, counting the room set aside for
 *  replies under way (all but `except`'s own): `full` is the refusal, `more` what the same save writes beside the
 *  channel's files (an agent's record of the hour, a first message's room). The owner's posts and the agents' alike. */
const roomFor = (full: string, more = 0, except?: string) => (grows: number) => { if (disk.used() + grows + more + holding(except) > QUOTA) throw bad(full, 507); };
const FULL = "Channels are full on this OS, so that wasn't posted. Take some old posts out of Channels on your OS, then post again.";
const FULL_FILE = "Channels are full on this OS, so that chat wasn't filed. Take some old posts out of Channels on your OS, then file it again.";
/** A new post, given its place and saved (with the older posts' move, when the file has grown past its size) before
 *  anyone can read it back. A save that fails leaves the channel exactly as it was: when the older posts' new file was
 *  written and the live file then wasn't, that new file is taken away again (the live file still holds those posts), so
 *  it never lingers or counts against the folder. `fits`: called before anything is written with how many bytes the
 *  folder grows by, counted from the very bytes this writes (it throws to refuse). */
function put(c: Kept, p: Omit<ChannelPost, "seq">, o: { read?: boolean; fits?: (grows: number) => void } = {}): ChannelPost {
  const b = book(c.id), made: ChannelPost = { ...p, seq: b.next };
  const next: Book = {
    ...b, next: b.next + 1, posts: [...b.posts, made], activity: p.at,
    links: made.threadRef ? withRef(b.links, made.threadRef, made.kind === "filed" ? made.seq : undefined) : b.links,
    ...(o.read ? { read: made.seq, readAt: p.at } : {}), // the owner posting here has seen what's here
  };
  const plan = planned(c.id, next);
  o.fits?.(plan.buf.length - disk.size(bookName(c.id)) + plan.older.reduce((n, a) => n + a.buf.length - disk.size(archName(c.id, a.n)), 0));
  const wrote: number[] = [];
  try {
    for (const a of plan.older) { writeBytes(archName(c.id, a.n), a.buf); wrote.push(a.n); forget(c.id, a.n); }
    commitBook(c.id, plan.book, plan.buf);
  } catch (e) {
    for (const n of wrote) dropArchive(c.id, n);
    throw e;
  }
  told(c.id);
  return made;
}
/** One post changed (where a reply stands, the chat it turned out to be in), wherever the post is by now. False when
 *  it's gone. `activity`: the channel moved too. `fits`: as put()'s, with what the change adds to the folder. */
function change(channel: string, postId: string, fn: (p: ChannelPost) => ChannelPost, activity?: string, fits?: (grows: number) => void): boolean {
  const at = locate(channel, (x) => x.id === postId);
  if (!at) return false;
  const b = book(channel), now = fn(at.p);
  const links = !at.p.threadRef && now.threadRef ? withRef(b.links, now.threadRef) : b.links;
  if (at.n === null) {
    const posts = b.posts.slice();
    posts[at.i] = now;
    const next: Book = { ...b, posts, links, ...(activity ? { activity } : {}) }, buf = bookBytes(next);
    fits?.(buf.length - disk.size(bookName(channel)));
    commitBook(channel, next, buf);
  } else { // (it moved to an older file while the reply was on its way)
    const posts = archive(channel, at.n).slice();
    posts[at.i] = now;
    const next = links !== b.links || activity ? { ...b, links, ...(activity ? { activity } : {}) } : null;
    fits?.(archBytes(channel, at.n, posts).length - disk.size(archName(channel, at.n)) + (next ? bookBytes(next).length - disk.size(bookName(channel)) : 0));
    rewriteArchive(channel, at.n, posts, next);
  }
  told(channel);
  return true;
}
/** One post taken out, wherever it is; what the channel links follows. */
function take(channel: string, at: NonNullable<ReturnType<typeof locate>>) {
  const b = book(channel), links = withoutRef(b.links, at.p);
  if (at.n === null) commitBook(channel, { ...b, posts: b.posts.filter((_, i) => i !== at.i), links });
  else {
    const posts = archive(channel, at.n).filter((_, i) => i !== at.i);
    rewriteArchive(channel, at.n, posts, { ...b, links, archives: b.archives.map((m) => (m.n === at.n ? archOf(m.n, posts, m) : m)) });
  }
  told(channel);
}

// what the agent's reply was, as far as a channel shows it (the chat has all of it)
function heard(said: string) {
  const t = redact(typed(said).trim());
  if (t.length <= LIMITS.answer) return t;
  const cut = t.slice(0, LIMITS.answer), at = cut.lastIndexOf("\n");
  return `${(at > LIMITS.answer * 0.6 ? cut.slice(0, at) : cut).trimEnd()} …`;
}
const driving = new Set<string>();          // the chats a reply is being read in, from here
const starting = new Map<string, number>(); // "<channel>:<profile>" → first messages whose chat Hermes is still making
const startKey = (channel: string, profile: string) => `${channel}:${profile}`;
/** Send one message to an agent and read the reply to the end, whether or not a browser is open (Hermes drops a run
 *  whose stream is let go). The chat is made first when there isn't one. Never throws: what happened is on the post. */
async function drive(channel: string, postId: string, profile: string, session: string | null, words: string) {
  let sid = session, state: Answer["state"] = "failed", said = "";
  try {
    if (!sid) {
      try {
        const made = await comms.createSession(profile);
        if (typeof made.id !== "string" || !SESSION.test(made.id)) throw new Error("no session");
        sid = made.id;
        change(channel, postId, (p) => ({ ...p, threadRef: { profile, session: sid! } }), undefined, roomFor(FULL, 0, postId));
        held.delete(postId); // (saved: it's counted in the folder now)
      } finally { // from here the post names its chat (or failed): the next message finds it, or starts over
        const key = startKey(channel, profile), n = (starting.get(key) ?? 1) - 1;
        if (n > 0) starting.set(key, n); else starting.delete(key);
      }
    }
    const key = `${profile}:${sid}`;
    driving.add(key);
    // A chat filed in a project carries what Crew's own send carries; a chat the channel has just made gets the owner's
    // words exactly as typed, nothing in front (server/agent-turn.ts). A tab showing the channel sees the reply land: no
    // "replied" notice.
    try { ({ state, said } = await agentTurn(profile, sid, words, { blocks: !!session, quiet: () => lookingAt(`channel:${channel}`) })); }
    finally { driving.delete(key); }
  } catch { state = "failed"; }
  held.delete(postId);
  // the reply's words when they fit; when the channels are full, the end alone (where it stands, never longer than the
  // "coming" it replaces): the reply is in the chat, and the post says so
  const end = (text: string, at: string) => (p: ChannelPost): ChannelPost => ({ ...p, answer: { state, text, at } });
  try {
    const at = iso();
    try { change(channel, postId, end(heard(said), at), at, roomFor(FULL)); }
    catch (e) { if (!(e instanceof ContentError && e.code === 507)) throw e; change(channel, postId, end("", at), at); }
  } catch { console.error("[channels] A reply couldn't be written to its channel."); }
  replying.delete(postId);
  for (const key of [...archived.keys()]) if (key.startsWith(`${channel}:`)) archived.delete(key); // (read again: an end that wasn't saved shows as not finished)
}

/** The owner posts in a channel: a note, or a message for an agent. Who it goes to: the post it replies to, else the
 *  agent picked, else the first agent @mentioned, else the channel's own agent when it answers every message. With an
 *  agent it carries on the channel's running chat with that agent, or starts a new one (`thread: "new"`).
 *  One channel, one running chat with an agent: while Hermes is still making the chat for a first message, a second
 *  message waits (it's refused, with why), so two sent close together never become two chats. A chat that can't be
 *  written in from here (from Discord or a schedule, or one Hermes no longer has) takes no reply: it stays a link.
 *  Words go into a chat that already exists only when Hermes' own database confirms, right then, that it has the chat
 *  and the chat started in the OS. With no database to ask, or one that's locked or can't be read, the send is refused
 *  (503) and nothing is saved; a new thread, which is a chat the OS makes itself, still goes.
 *  A note (`note: true`) may also carry a `title` and `links`, checked as an agent's post's are (the phone's Channels
 *  page drops a link this way); a note with a link needs no words. A message for an agent takes neither. */
export function ownerPost(id: string, input: any) {
  // a /secret line anywhere in it (a note too) is never kept or sent: refused before the channel is read
  if (holdsSecretLine(String(input?.text ?? ""))) throw bad(SECRET_NOT_CHAT);
  const c = open(id), words = block(input?.text, LIMITS.ownerBody, "A message");
  const title = input?.title === undefined || input?.title === null ? "" : oneLine(input.title, LIMITS.title, "The title"), list = links(input?.links);
  if ((title || list.length) && (input?.note !== true || (input?.reply !== undefined && input.reply !== null))) throw bad("Only a note takes a title or links. Tick Just a note.");
  if (markupProblem(title)) throw bad("A title is plain words.");
  if (!words && !list.length) throw bad("Write something first.");
  const agents = roster();
  let profile: string | null = null, session: string | null = null;
  if (input?.reply !== undefined && input.reply !== null) {
    const to = typeof input.reply === "string" && POST_ID.test(input.reply) ? locate(c.id, (p) => p.id === input.reply)?.p : undefined;
    if (!to?.threadRef) throw bad("That post has no chat to reply in.", 409);
    ({ profile, session } = to.threadRef);
    const st = access(to.threadRef);
    if (st.gone) throw bad(`That chat with ${agentName(profile)} isn't in Crew any more, so there's nowhere to reply. Start a new thread instead.`, 409);
    if (st.readOnly) throw bad(`That chat with ${agentName(profile)} didn't start in the OS, so it can be read here but not written in. Start a new thread instead.`, 409);
    if (!st.writable) throw UNCHECKED(profile, "that chat"); // nobody can vouch for it right now: nothing goes into it on trust
  } else if (input?.note !== true) {
    profile = input?.agent ? agentFor(input.agent) : mentioned(words, agents)[0] ?? (c.autoReply ? c.defaultAgent : null);
    if (profile && input?.thread !== "new") {
      if (starting.has(startKey(c.id, profile))) throw bad(`${agentName(profile)} is still starting this channel's chat. Wait for the reply, or start a new thread.`, 409);
      // the channel's running chat with that agent: the newest one a message can still go into, and only once Hermes'
      // own database says it can (one nobody can vouch for right now stops the send: it's never passed over for a new
      // chat, and never written in on trust)
      if (book(c.id).links.some((l) => l.profile === profile)) for (const p of back(c.id)) {
        if (p.kind !== "thread" || p.threadRef?.profile !== profile) continue;
        const st = access(p.threadRef);
        if (st.readOnly) continue;
        if (!st.writable) throw UNCHECKED(profile, "this channel's running chat");
        session = p.threadRef.session;
        break;
      }
    }
  }
  const at = iso();
  if (!profile) {
    const p = put(c, { id: `p${hex(6)}`, at, kind: "post", by: "owner", byName: OWNER, ...(title ? { title: redact(title) } : {}), body: redact(words), links: list }, { read: true, fits: roomFor(FULL) });
    return { post: p, sent: null };
  }
  const name = agentName(profile);
  if (!features.on("crew")) throw bad("Crew is off on this OS, so nobody can answer. Tick Just a note to save it.", 409);
  if (!agents.some((a) => a.id === profile)) throw bad(`${name} can't be reached from this OS right now, so nothing was sent. Tick Just a note to save it without an answer.`, 409);
  if (session && (driving.has(`${profile}:${session}`) || comms.running(profile, session))) throw bad(`${name} is still working in that chat. Wait for the reply, or start a new thread.`, 409);
  const hold = session ? 0 : refBytes(profile); // (a first message names its chat later: its room is set aside now)
  const p = put(c, {
    id: `p${hex(6)}`, at, kind: "thread", by: "owner", byName: OWNER, body: redact(words), links: [], to: profile,
    ...(session ? { threadRef: { profile, session } } : {}), answer: { state: "working", text: "", at },
  }, { read: true, fits: roomFor(FULL, hold) });
  if (hold) held.set(p.id, hold);
  if (!session) starting.set(startKey(c.id, profile), (starting.get(startKey(c.id, profile)) ?? 0) + 1);
  replying.add(p.id);
  void drive(c.id, p.id, profile, session, words);
  return { post: p, sent: { profile, name, continued: !!session } };
}

/** A Crew chat that already exists, put in a channel (as one is moved into a project). It must be a chat Hermes has
 *  under that agent, on the Crew list (never an id taken on trust). One channel at a time: filing it somewhere else
 *  moves it, the new card saved before the old one is taken off, so a save that fails never leaves it in neither; and
 *  when the old card then can't be taken off, the new one is taken back (this channel's file as it was, byte for
 *  byte), so it's never left in both. */
export function fileChat(id: string, input: any) {
  const c = open(id);
  if (!known(input?.profile)) throw bad("Say whose chat it is.");
  const profile: string = input.profile;
  if (typeof input?.session !== "string" || !SESSION.test(input.session)) throw bad("Say which chat.");
  const chat = features.on("crew") ? comms.chatKnown(profile, input.session) : undefined;
  if (chat === undefined) throw bad(`${agentName(profile)}'s chats can't be read right now, so nothing was filed. Try again in a moment.`, 503);
  if (chat === null || comms.HIDDEN_SOURCES.has(chat.source ?? "")) throw bad("That chat isn't on the Crew list any more.", 404);
  const ref = { profile, session: chat.root }, key = threadKey(ref);
  const title = input?.title === undefined || input.title === null ? "" : redact(oneLine(input.title, LIMITS.title, "The chat's name"));
  const card = (channel: string) => { const l = book(channel).links.find((x) => threadKey(x) === key && x.filed !== undefined); return l ? locate(channel, (p) => p.seq === l.filed && p.kind === "filed") : null; };
  const here = card(c.id), elsewhere = load().channels.filter((o) => o.id !== c.id).flatMap((o) => { const at = card(o.id); return at ? [{ channel: o.id, at }] : []; });
  // this channel as it is, kept for a move that has to be undone
  const was = !here && elsewhere.length ? { book: book(c.id), raw: rawOf(bookName(c.id)) } : null;
  const p = here?.p ?? put(c, { id: `p${hex(6)}`, at: iso(), kind: "filed", by: "owner", byName: OWNER, ...(title ? { title } : {}), body: "", links: [], threadRef: ref }, { fits: roomFor(FULL_FILE) });
  try { for (const o of elsewhere) take(o.channel, o.at); }
  catch (e) {
    if (was) {
      const now = book(c.id);
      if (putBack(bookName(c.id), was.raw)) {
        books.set(c.id, was.book);
        for (const a of now.archives) if (!was.book.archives.some((x) => x.n === a.n)) dropArchive(c.id, a.n); // (older posts the new card's save moved out)
        told(c.id);
      }
    }
    throw e;
  }
  return { post: p, moved: !here && elsewhere.length > 0, already: !!here };
}
/** Take a post off a channel (the owner's own call). A linked chat stays in Crew; only its card here goes. */
export function removePost(id: string, postId: string) {
  const c = find(id), at = POST_ID.test(postId) ? locate(c.id, (p) => p.id === postId) : null;
  if (!at) throw bad("That post isn't there any more.", 404);
  if (at.p.answer?.state === "working") throw bad("A reply is still coming for that one. Try again when it's done.", 409);
  take(c.id, at);
  return { ok: true };
}

// ── agents: read the channels, post into one ─────────────
// when each agent posted in the last hour: kept on disk, so a restart doesn't hand out another sixty
let hours: Map<string, number[]> | null = null;
/** The hour's record. No file yet: nobody has posted. A file that's there and can't be read, or isn't the record this
 *  wrote, is never taken for an empty hour (that would hand every agent another sixty): the post is refused, 503, until
 *  the file is put right. */
function posted(now: number): Map<string, number[]> {
  if (!hours) {
    const v = readJson(RATE), read = new Map<string, number[]>();
    if (v !== undefined) {
      const ok = obj(v) && obj(v.agents) && Object.values(v.agents).every((list) => Array.isArray(list) && (list as unknown[]).every((t) => typeof t === "number" && Number.isFinite(t)));
      if (!ok) { console.error("[channels] rate.json is there but isn't the record of who posted this hour. Left as it is."); throw bad(UNREADABLE, 503); }
      for (const [agent, list] of Object.entries((v as { agents: Record<string, number[]> }).agents)) read.set(agent, list);
    }
    hours = read;
  }
  for (const [agent, list] of hours) { // a time in the future (a clock set back) counts as now, never as forever
    const live = list.filter((t) => now - t < HOUR).map((t) => Math.min(t, now)).slice(-AGENT_HOURLY * 2);
    if (live.length) hours.set(agent, live); else hours.delete(agent);
  }
  return hours;
}
/** The hour's record with one more post for this agent, as it will be written. */
function charged(agent: string, now: number) {
  const next = new Map(posted(now));
  next.set(agent, [...(next.get(agent) ?? []), now]);
  return { next, buf: bytesOf({ v: 1, agents: Object.fromEntries(next) }) };
}
const CREDENTIAL = "That link carries a key, a token or a sign-in. Send the plain address without it.";
const HIDDEN = "A link can't have a line break or another hidden character in it. Send the plain address.";
const NESTED = "That link has addresses inside addresses, too deep to check. Send the plain address.";
// A parameter that says what it is by its name, in the query or after the # (a page's own route too: #/done?code=…).
// server/redact.ts knows secrets by their shape; an address also names them. These names are a sign-in whatever the
// value, however short (an OAuth code=, a key=, a sig=): any value at all refuses the link.
const CREDENTIAL_NAMES = new Set(["code", "token", "access_token", "id_token", "refresh_token", "api_key", "apikey", "key", "secret", "password", "auth", "sig", "signature"]);
// A name with one of these words in it (X-Amz-Signature=, sessionSecret=, page_token=…), with any value.
const NAMES_A_SECRET = new Set(["token", "secret", "password", "passwd", "pwd", "signature", "sig", "jwt", "bearer", "credential", "credentials", "apikey", "authorization", "otp"]);
// Words that are often something else (sort_key, author_auth, passport…): only with a value that looks made up.
const MAY_NAME_ONE = new Set(["key", "auth", "pass", "pat"]);
const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const madeUp = (v: string) => v.length >= 12 && /[A-Za-z]/.test(v) && /\d/.test(v) && !/\s/.test(v);
/** A line break or another character that isn't there to be seen in an address: C0 and C1 controls, DEL, and the line
 *  and paragraph separators. The one check: the phone's link box asks it of what was typed, before taking it apart,
 *  and linkFault asks it of an address at every reading. */
export const HIDDEN_CHAR = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// How many times an address's percent-writing is undone to read it, and how deep a value that is itself an address is
// looked into: one still percent-written (or still holding more) past that is refused, never taken as plain
const DEPTH = 4;
const ENCODED = /%[0-9a-f]{2}/i;
/** Percent-writing undone once, as UTF-8 (a run that isn't UTF-8 reads as U+FFFD, never as a control it wasn't). */
const undo = (t: string) => t.replace(/(?:%[0-9a-f]{2})+/gi, (run) => Buffer.from(run.replace(/%/g, ""), "hex").toString("utf8"));
/** An address as written, then with its percent-writing undone, again while there's more: every reading, or "nested"
 *  when it's still percent-written after DEPTH of them (%2525250d is never a plain address). */
function readings(url: string): string[] | "nested" {
  const out = [url];
  for (let t = url; ENCODED.test(t);) {
    if (out.length > DEPTH) return "nested";
    out.push(t = undo(t));
  }
  return out;
}
/** Every name=value in words that are an address (its query and what follows its #) or a query, split at & ; ? and #,
 *  each read once more (a + is a space, percent-writing undone). */
function pairsIn(text: string): [string, string][] {
  let part = text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) { try { const u = new URL(text); part = u.search + u.hash; } catch {} }
  const read = (v: string) => undo(v.replace(/\+/g, " "));
  return part.split(/[&;?#]/).filter(Boolean).map((piece): [string, string] => {
    const at = piece.indexOf("=");
    return [read(at < 0 ? piece : piece.slice(0, at)), read(at < 0 ? "" : piece.slice(at + 1))];
  });
}
const namesOne = (name: string, value: string) => !!value.trim()
  && (CREDENTIAL_NAMES.has(name.trim().replace(/^[/!]+/, "").toLowerCase().replace(/[-\s]+/g, "_"))
    || wordsOf(name).some((w) => NAMES_A_SECRET.has(w) || (MAY_NAME_ONE.has(w) && madeUp(value))));
/** A parameter that names a secret, in an address's query or after its #, and in every piece that is itself an address
 *  or a query once read (a sign-in's way back: next=https%3A%2F%2F…%2Fcb%3Fcode%3Dab, or the same percent-written
 *  twice, which reads as one piece with no = of its own), DEPTH levels deep: one that still holds more at the last of
 *  them is "nested". */
function namesSecret(text: string, depth = 0): "secret" | "nested" | null {
  for (const [name, value] of pairsIn(text)) {
    if (namesOne(name, value)) return "secret";
    for (const piece of [name, value]) {
      if (!/[?#=&;]/.test(piece) && !ENCODED.test(piece)) continue;
      if (depth + 1 >= DEPTH) return "nested";
      const inner = namesSecret(piece, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}
/** What's wrong with an address as a channel's link, or null when nothing is: http or https with a host, no user name or
 *  password, no hidden character however it's written, not percent-written deeper than DEPTH, and nothing that is a
 *  secret or says it holds one, in it or in an address inside it. One check for a link saved (links) and a link shown
 *  (feed, and the phone's Channels page), so one saved before it was this strict never reaches a screen.
 *  A link is shown and opened as written, so it can't be cleaned the way words are: one that holds a secret (a
 *  webhook's own address, a token or a key in it, however it's percent-written) is refused whole, never saved. */
export function linkFault(raw: unknown): "address" | "scheme" | "sign-in" | "hidden" | "nested" | "secret" | null {
  if (typeof raw !== "string" || !raw.trim() || raw.length > LIMITS.url) return "address";
  const read = readings(raw);
  if (read === "nested") return "nested";
  if (read.some((t) => HIDDEN_CHAR.test(t))) return "hidden";
  if (/\s/.test(raw.trim())) return "address";
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return "address"; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return "scheme";
  if (u.username || u.password) return "sign-in";
  if (!u.hostname) return "address";
  const href = readings(u.href);
  if (href === "nested") return "nested";
  if (href.some((t) => HIDDEN_CHAR.test(t))) return "hidden";
  const named = namesSecret(u.search + u.hash);
  if (named) return named;
  const all = [...read.map((t) => t.trim()), ...href];
  return all.some((t) => redact(t) !== t || redact(t.replace(/[?&#;]/g, " ")) !== t.replace(/[?&#;]/g, " ")) ? "secret" : null;
}
/** A post as it's sent to a screen: a link the check refuses now goes out withheld (ChannelLink). */
const WITHHELD: ChannelLink = { label: "", url: "", withheld: true };
const sendable = (p: ChannelPost): ChannelPost => (p.links.some((l) => linkFault(l.url)) ? { ...p, links: p.links.map((l) => (linkFault(l.url) ? WITHHELD : l)) } : p);
function links(v: unknown): ChannelLink[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw bad("links is a list of web addresses, or of { label, url }");
  if (v.length > LIMITS.links) throw bad(`At most ${LIMITS.links} links in a post.`);
  return (v as unknown[]).map((item) => {
    const l = typeof item === "string" ? { url: item } : item;
    if (!obj(l) || Object.keys(l).some((k) => k !== "url" && k !== "label")) throw bad("each link is a web address, or { label, url }");
    const fault = linkFault(l.url);
    if (fault === "scheme") throw bad("a link is a web address: http or https only");
    if (fault === "sign-in") throw bad("a link can't carry a user name or password");
    if (fault === "hidden") throw bad(HIDDEN);
    if (fault === "nested") throw bad(NESTED);
    if (fault === "secret") throw bad(CREDENTIAL);
    if (fault) throw bad("each link needs a web address (http or https)");
    const label = l.label === undefined || l.label === null ? "" : oneLine(l.label, LIMITS.label, "A link's label");
    if (markupProblem(label)) throw bad("A link's label is plain words.");
    return { label: redact(label), url: new URL((l.url as string).trim()).href };
  });
}
export function agentList() {
  const s = load(), secs = new Map(s.sections.map((x) => [x.id, x]));
  const channels = s.channels.filter((c) => !away(s, c)).sort((a, b) => byOrder(secs.get(a.sectionId)!, secs.get(b.sectionId)!) || byOrder(a, b));
  return {
    note: `Post with channels.message, by a channel's slug or its id (the id never changes; a renamed channel's old slug still finds it). ${OWNER} reads these in Crew → Channels.`,
    sections: s.sections.filter((x) => !x.archived).sort(byOrder).map((x) => ({ id: x.id, name: x.name })),
    channels: channels.map((c) => ({ id: c.id, slug: c.slug, name: c.name, section: secs.get(c.sectionId)?.name ?? "", description: c.description, defaultAgent: c.defaultAgent })),
  };
}
const FIELDS = new Set(["title", "body", "links", "needsYou"]);
export function agentPost(ref: string, input: any, agent: string) {
  const c = open(ref, { agents: true });
  if (!obj(input)) throw bad("Send { body } and, if you like, title, links and needsYou.");
  const extra = Object.keys(input).filter((k) => !FIELDS.has(k));
  if (extra.length) throw bad(`A post takes title, body, links and needsYou. Not: ${extra.slice(0, 5).join(", ")}. Who posted comes from your key.`);
  const title = input.title === undefined || input.title === null ? "" : oneLine(input.title, LIMITS.title, "The title");
  const body = block(input.body, LIMITS.body, "The body");
  if (!body) throw bad("Say what you're posting: body.");
  const why = markupProblem(title) ?? markupProblem(body);
  if (why) throw bad(why);
  if (input.needsYou !== undefined && typeof input.needsYou !== "boolean") throw bad("needsYou is true or false");
  const list = links(input.links), cleanTitle = redact(title), cleanBody = redact(body), needsYou = input.needsYou === true, now = Date.now();
  const hour = posted(now); // (read before anything else: an hour's record that can't be read refuses the post)
  // the same post again while it's fresh (a job that retried) is the same post: no second copy, no second notice.
  // The same means all of it (its links and whether it waits on the owner too), anywhere in the last ten minutes.
  const sameLinks = JSON.stringify(list);
  for (const p of back(c.id)) {
    if (now - Date.parse(p.at) >= SAME_WITHIN) break; // (posts are kept in the order they were made)
    if (p.kind === "post" && p.by === agent && (p.title ?? "") === cleanTitle && p.body === cleanBody && !!p.needsYou === needsYou && JSON.stringify(p.links) === sameLinks)
      return { post: p, channel: { id: c.id, slug: c.slug }, duplicate: true };
  }
  if ((hour.get(agent) ?? []).length >= AGENT_HOURLY) throw bad(`That's ${AGENT_HOURLY} posts from you in the last hour. Gather the rest into one post, or wait.`, 429);
  const made = { id: `p${hex(6)}`, at: iso(now), kind: "post" as const, by: agent, byName: agentName(agent), ...(cleanTitle ? { title: cleanTitle } : {}), body: cleanBody, links: list, ...(needsYou ? { needsYou: true as const } : {}) };
  // Posts are never dropped, so the folder has a size it stops at. What this post adds is counted from the very bytes
  // it writes: the channel's file as it will be, any file of older posts moved out with it, and the hour's record.
  const rate = charged(agent, now);
  const p = put(c, made, { fits: roomFor(`Channels are full on this OS, so that wasn't posted. Tell ${OWNER}: the channels' files need clearing out before agents can post again.`,
    rate.buf.length - disk.size(RATE)) });
  hours = rate.next; // only a post that was saved counts
  try { disk.write(RATE, rate.buf); } catch { console.error("[channels] The record of who posted this hour couldn't be saved."); }
  log(agent, "channels.message", null, `posted in #${c.slug}${cleanTitle ? `: “${cleanTitle}”` : ""}${p.needsYou ? " (needs you)" : ""}`);
  // who and where, never the words (summaries only: server/notify.ts), and for the owner alone: a channel's name is theirs
  if (p.needsYou) notify({ category: "crew", owner: true, key: `channel:${c.id}:${p.id}`, url: `/?crew=channel&channel=${c.id}`, title: `${p.byName} needs you in #${c.slug}`, body: "Open the channel to read it." });
  return { post: p, channel: { id: c.id, slug: c.slug }, duplicate: false };
}

// ── the catalog (agent-routes.ts lists these) and the routes ─
const P = (type: Param["type"], desc: string, more: Partial<Param> = {}): Param => ({ type, desc, ...more });
export const ACTIONS: Action[] = [
  { name: "channels.list", method: "GET", path: "/os/api/agent/channels", summary: `${OWNER}'s channels in Crew (the OS's own, in place of Discord): each one's slug, name, section, what it's for and which agent answers there. Read it before you post, and pick the channel whose description fits.` },
  { name: "channels.message", method: "POST", path: "/os/api/agent/channels/:id/messages", summary: `Post into one of ${OWNER}'s channels: a recap, a find, a heads-up. Plain text or Markdown (no HTML, no pictures); web links go in links. It shows as unread in Crew → Channels under your own name (from your key). Set needsYou only when it waits on ${OWNER}; for a go on a step or an answer you can't work without, use asks.add. The same post again within ten minutes is the same post.`, params: {
    id: P("string", "the channel: its slug (recaps) or its id, from channels.list", { required: true, in: "path" }),
    title: P("string", `one line, up to ${LIMITS.title} characters: what this is, e.g. "Morning brief, Dec 7"`),
    body: P("string", `the post itself, up to ${LIMITS.body.toLocaleString("en-US")} characters: the answer first, short sections after`, { required: true }),
    links: P("array", `up to ${LIMITS.links} web addresses (http or https), each a string or { "label": "…", "url": "https://…" }`),
    needsYou: P("boolean", `true when it waits on ${OWNER}: the channel shows Needs you`),
  } },
];

export function register({ on, json, body, agentOf }: Kit) {
  const who = (req: IncomingMessage) => agentOf(req)!;
  on("GET", "/os/api/agent/channels", (_q, res) => json(res, 200, agentList()));
  on("POST", "/os/api/agent/channels/:id/messages", async (req, res, _u, [id]) => {
    const r = agentPost(decodeURIComponent(id), await body(req, 100_000), who(req));
    json(res, 200, { ok: true, duplicate: r.duplicate, channel: r.channel, post: { id: r.post.id, at: r.post.at, by: r.post.by, title: r.post.title ?? "", links: r.post.links.length, needsYou: !!r.post.needsYou } });
  });

  // The owner's: not /os/api/agent/* routes, and a request carrying an Authorization header (an agent key) is refused
  // by its presence, with the owner's cookie or without.
  const NO_AGENTS = { error: `Only ${OWNER} runs the channels here. Agents read them with channels.list and post with channels.message.` };
  type H = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
  const mine = (h: H): H => (req, res, u, p) => (req.headers.authorization !== undefined ? json(res, 403, NO_AGENTS) : h(req, res, u, p));
  // …and for what counts the linked chats: those as they are now, waited for a moment at most (chat-marks.ts settle)
  const chatsNow = (look = false) => (features.on("crew") ? chatMarks.settle({ look }) : Promise.resolve());
  on("GET", "/os/api/channels", mine(async (_q, res, u) => (await chatsNow(), json(res, 200, overview({ archived: u.searchParams.get("archived") === "1" })))));
  on("GET", "/os/api/channels/unread", mine(async (_q, res) => { await chatsNow(); json(res, 200, catchUp()); }));
  on("POST", "/os/api/channels/read-all", mine(async (req, res) => { const b = await body(req, 20_000); await chatsNow(); json(res, 200, markAllRead(b)); }));
  on("POST", "/os/api/channels/sections", mine(async (req, res) => json(res, 200, addSection(await body(req, 4_000)))));
  on("POST", "/os/api/channels/sections/order", mine(async (req, res) => json(res, 200, orderSections(await body(req, 20_000)))));
  on("PATCH", "/os/api/channels/sections/:id", mine(async (req, res, _u, [id]) => json(res, 200, editSection(decodeURIComponent(id), await body(req, 4_000)))));
  on("POST", "/os/api/channels/order", mine(async (req, res) => json(res, 200, orderChannels(await body(req, 20_000)))));
  on("POST", "/os/api/channels", mine(async (req, res) => json(res, 200, addChannel(await body(req, 8_000)))));
  // (before /:id, which would take "updates" for a channel)
  on("GET", "/os/api/channels/updates", mine((_q, res, u) => json(res, 200, updates({ next: u.searchParams.get("next") ?? undefined, channel: u.searchParams.get("channel") ?? undefined, limit: Number(u.searchParams.get("limit")) || undefined }))));
  on("POST", "/os/api/channels/updates/seen", mine(async (req, res) => json(res, 200, seen(await body(req, 60_000)))));
  // ?before=<a post's place> and ?since=<a post's place>: whole numbers from 1 (anything else is as if not given)
  const at = (u: URL, name: string) => { const v = u.searchParams.get(name), n = v !== null && /^[1-9]\d{0,15}$/.test(v) ? Number(v) : NaN; return Number.isSafeInteger(n) ? n : undefined; };
  on("GET", "/os/api/channels/:id", mine(async (q, res, u, [id]) => {
    const ahead = !!q.headers["x-bwos-ahead"];
    await chatsNow(ahead);
    if (!ahead) return openFeed(res, u, id);
    const got = feedAhead(decodeURIComponent(id));
    if (got.owed) res.setHeader("x-bwos-ahead", "again");
    json(res, 200, got.feed);
  }));
  const openFeed = (res: ServerResponse, u: URL, id: string) => json(res, 200, feed(decodeURIComponent(id), { before: at(u, "before"), since: at(u, "since"), limit: Number(u.searchParams.get("limit")) || undefined }));
  on("PATCH", "/os/api/channels/:id", mine(async (req, res, _u, [id]) => json(res, 200, editChannel(decodeURIComponent(id), await body(req, 8_000)))));
  on("POST", "/os/api/channels/:id/read", mine(async (req, res, _u, [id]) => { const b = await body(req, 20_000); await chatsNow(); json(res, 200, markRead(decodeURIComponent(id), b)); }));
  on("POST", "/os/api/channels/:id/posts", mine(async (req, res, _u, [id]) => json(res, 200, ownerPost(decodeURIComponent(id), await body(req, 100_000)))));
  on("POST", "/os/api/channels/:id/file", mine(async (req, res, _u, [id]) => json(res, 200, fileChat(decodeURIComponent(id), await body(req, 8_000)))));
  on("DELETE", "/os/api/channels/:id/posts/:post", mine((_q, res, _u, [id, pid]) => json(res, 200, removePost(decodeURIComponent(id), decodeURIComponent(pid)))));
}
