// Read, unread and done for every Crew chat, and the marks on the Crew list. One rule for both places the owner reads chats:
// the web's list and the phone line (server/app-line/talks.ts) both ask stateOf() / statesOf() here.
//   A chat       a Hermes session and the sessions Hermes continued it in after compressing it (crew-search.ts's chain
//                rules), filed under the session it started as (its root). Marks and changes for any session of a
//                chain land on its root.
//   eligible     only a conversation a person is in can be unread: its source is one people talk through (PEOPLE), and
//                no room made it for one of its members (rooms.ts records those; the room is where that's read). A
//                one-shot, a scheduled run, the council, another agent's tool never is; those can still show Working.
//                A chat Hermes' database can be read and doesn't have yet isn't, unless the caller vouches for it (the
//                phone line for talks it started itself). While the database can't be read at all, no chat is.
//   unread       answers (the agent's words with no tool call, live or compacted, never rewound) above the chat's
//                `seen` mark, or the owner's own unread mark, or a snooze that came due. Never for a chat that isn't
//                eligible.
//   done         settled, and no answer above `doneUpTo`.
// Marks on the web's list, at most one per chat: needs (the agent stopped to ask for an OK on a reply the OS carries,
// server/chat-activity.ts), working (a reply the OS carries, or the chat's newest saved step is the owner's message, a
// tool call or a tool's result, under WORKING_S old), new (unread). Truth: Hermes' state.db, opened read-only, plus
// data/chat-filing.json (server/chat-filing.ts). Nothing here writes to Hermes' files. Live: the Crew list is told
// `crew-chats` on the notify stream when a profile's database moved, a record changed, or a Working mark ran out.
// On a serving OS the databases are read by a thread of their own (server/hermes-mirror.ts): whoever is about to ask waits
// for settle() first, a moment at most, and everything here answers from what was last read. A database that can't be read
// just now keeps its last answer; one never read yet is said to be away (`away`), never to have nothing in it. A script or
// a test in its own process reads directly, by the same code (server/hermes-view.ts).
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { config } from "./config.ts";
import { stateDb } from "./comms.ts";
import * as mirror from "./hermes-mirror.ts";
import { sessionTable } from "./hermes-sessions.ts";
import { chatsOf, shapeOf, tipsOf, topOf, WORKING_S, type Read, type Shape, type Tip, type View } from "./hermes-view.ts";
import { memberSessions } from "./rooms.ts";
import * as filing from "./chat-filing.ts";
import * as activity from "./chat-activity.ts";
import { showing, tell } from "./notify.ts";

export type Mark = "needs" | "working" | "new";
export type ChatState = { mark?: Mark; done?: true; pinned?: true };
/** agents: per profile, chats marked new, needs, working, and every chat with an unread reply whatever its mark.
 *  tops: each profile's newest message id when this was read: what "read up to here" means for the list on screen. */
export type Marks = { chats: Record<string, Record<string, ChatState>>; agents: Record<string, { new: number; needs: number; working: number; unread: number }>; tops: Record<string, number>;
  /** Agents whose chats have never been read since the OS started and can't be just now: nothing is known, not nothing there. */ away?: string[] };
/** One chat's truth, the same for the web and the phone. */
export type ChatTruth = { root: string; eligible: boolean; unread: number; done: boolean; newest: number };

// Where a person talks to an agent: one list, the Crew panel's too (src/lib/chat-sources.ts).
export { PEOPLE, personal } from "../src/lib/chat-sources.ts";
import { personal } from "../src/lib/chat-sources.ts";
const fail = (message: string, code: number, extra: object = {}): never => { throw Object.assign(new Error(message), { code, ...extra }); };
const bad = (message: string) => fail(message, 400);
const busy = () => fail("The chat list couldn't be read just now. Try again in a moment.", 503, { extra: { retry: true } });
const bare = <T,>() => Object.create(null) as Record<string, T>;

export function profileOk(profile: string) {
  if (!config.hermes.profiles.some((p) => p.id === profile)) fail("That agent isn't on this OS.", 400);
}
export function sessionOk(session: string) {
  if (!/^[\w.:@+-]{1,200}$/.test(session)) fail("That conversation isn't one the OS knows.", 400);
}

// ── one profile's database ────────────────────────────────
function open<T>(profile: string, fn: (db: DatabaseSync, sh: Shape) => T, waitMs = 2000): T | null {
  const file = stateDb(profile);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${waitMs}`);
    return fn(db, shapeOf(db));
  } catch { views.delete(profile); return null; } finally { db?.close(); } // (it may have stopped half-way: read from its start next time)
}

// Rooms' member sessions, read again at most every few seconds (a room adds one when a member first speaks). `look`:
// each room's file as it is (the same sessions, without loading a room, which can save it: rooms.ts memberSessions),
// kept apart: a look never stands in for the reading that loads the rooms (and so puts right one the OS stopped in).
const ROOMS_MS = 5000;
let members = { at: 0, set: new Set<string>() }, looked = { at: 0, set: new Set<string>() };
function roomSessions(look = false) {
  const fresh = (m: typeof members) => Date.now() - m.at <= ROOMS_MS;
  if (fresh(members)) return members.set;
  if (!look) return (members = { at: Date.now(), set: memberSessions() }).set;
  if (!fresh(looked)) looked = { at: Date.now(), set: memberSessions({ look }) };
  return looked.set;
}

const views = new Map<string, Read>(); // what a script or a test read here itself

/** The furthest this profile's records say was read: its starting point, or any chat's read or done place. */
function seenHigh(profile: string) {
  const head = `h:${profile}:`;
  let hi = filing.startOf(profile) ?? -1;
  for (const [id, row] of Object.entries(filing.all())) if (id.startsWith(head)) hi = Math.max(hi, row.seen ?? -1, row.doneUpTo ?? -1);
  return hi;
}
/** Everything the rule needs from one profile's database, read again only when it moved. Null when it can't be read. */
function viewOf(profile: string, db: DatabaseSync, sh: Shape): View {
  const top = topOf(db);
  // a restored database: its newest id is below where this profile started, or below what was already read. Start it
  // over, all read, rather than hide new replies behind ids from before the restore.
  if (top < seenHigh(profile)) { filing.rebase(profile, top); views.delete(profile); }
  return built(profile, db, sh, top, filing.start(profile, () => top), roomSessions());
}
/** viewOf for a look, which writes nothing: no starting point is filed, a restored database isn't started over, and no
 *  room is loaded (rooms.ts can save one as it loads it). Null when that can't be said without writing (a profile with no
 *  starting point yet, or a restored database): its chats count for nothing until a read that may write puts it right. */
function peekOf(profile: string, db: DatabaseSync, sh: Shape): View | null {
  const top = topOf(db), base = filing.startOf(profile);
  if (base === undefined || top < seenHigh(profile)) return null;
  return built(profile, db, sh, top, base, roomSessions(true));
}
function built(profile: string, db: DatabaseSync, sh: Shape, top: number, base: number, rooms: Set<string>): View {
  const read = chatsOf(views.get(profile), db, sh, sessionTable(stateDb(profile), db), top, base, roomsOf(profile, rooms));
  views.set(profile, read);
  return read.view;
}
const roomsOf = (profile: string, rooms: Set<string>) => new Set([...rooms].filter((k) => k.startsWith(`${profile}:`)).map((k) => k.slice(profile.length + 1)));

// ── a serving OS: the reader's copy ───────────────────────
/** One agent's chats read again, from now. `look`: nothing is written for it (viewOf and peekOf's difference). */
const readChats = (profile: string, look: boolean) => mirror.reading(stateDb(profile), look ? "look" : "chats", async (ask) => {
  for (let tries = 0; tries < 3; tries++) {
    const base = filing.startOf(profile), seen = base === undefined ? 0 : seenHigh(profile);
    const top = await ask(stateDb(profile), { base, seen, rooms: [...roomsOf(profile, roomSessions(look))], now: Date.now() });
    if (top === null || look || (base !== undefined && top >= seen)) return;
    // no starting point yet, or a restored database (viewOf): put right, and read by it
    if (base === undefined) filing.start(profile, () => top); else filing.rebase(profile, top);
  }
});
/** Before anything here is asked on a serving OS: every agent's chats (or these agents') as they are now, waited for a
 *  moment at most (server/hermes-mirror.ts settle). Everywhere else at once: they're read as they're asked. */
export const settle = (o: { profiles?: string[]; look?: boolean } = {}) => {
  const ids = config.hermes.profiles.map((p) => p.id).filter((id) => !o.profiles || o.profiles.includes(id)), of = new Map(ids.map((id) => [stateDb(id), id]));
  return mirror.settle([...of.keys()], (file) => readChats(of.get(file)!, !!o.look), o.look);
};
/** The copy's chats, while they're by this profile's starting point and of the database its records are about. */
function copied(profile: string) {
  const chats = mirror.copyOf(stateDb(profile))?.chats;
  return chats && chats.view.base === filing.startOf(profile) && chats.view.top >= seenHigh(profile) ? chats : null;
}
const view = (profile: string, waitMs?: number) => (mirror.serving() ? copied(profile)?.view ?? null : open(profile, (db, sh) => viewOf(profile, db, sh), waitMs));

/** The sessions of a profile whose newest saved step, of the last few minutes, is the agent's finished answer. */
export function answered(profile: string, now = Date.now()): Set<string> {
  const read = mirror.serving() ? (({ view: v, tips: tip }) => ({ v, tip }))(copied(profile) ?? { view: null, tips: null })
    : open(profile, (db, sh) => { const v = viewOf(profile, db, sh); return { v, tip: v ? tipsOf(db, sh, v, now) : null }; });
  const out = new Set<string>();
  for (const [root, tip] of read?.tip ?? []) if (tip.role === "assistant" && !tip.calls) for (const id of read!.v?.roots.get(root)?.parts ?? [root]) out.add(id);
  return out;
}

/** The chat a session belongs to (itself, unless Hermes continued another chat in it). */
export function rootOf(profile: string, session: string): string {
  return view(profile)?.rootOf.get(session) ?? session;
}

/** One profile's chats read once: for a session, every session of its chat (itself alone when the database doesn't have
 *  it), and whether a person is in it (`truth`'s rule: a one-shot, the council and a room's member session aren't). */
export function chatReader(profile: string): (session: string) => { root: string; parts: string[]; person: boolean | null } {
  const v = view(profile);
  return (session) => {
    const root = v?.rootOf.get(session) ?? session, r = v?.roots.get(root);
    return { root, parts: r?.parts ?? [session], person: r ? r.eligible : null };
  };
}

const above = (answers: number[], seen: number) => { let n = 0; for (let i = answers.length - 1; i >= 0 && answers[i] > seen; i--) n++; return n; };
function truth(v: View | null, root: string, row: filing.Filing | undefined, now: number, vouched: boolean): ChatTruth {
  const info = v?.roots.get(root);
  // the database knows it: its word; it can be read and simply doesn't have it yet: only on the caller's word; it can't
  // be read: nothing counts (an unread mark waits until it can be)
  const eligible = info ? info.eligible : !!v && vouched;
  const seen = row?.seen ?? v?.base ?? Infinity;
  const due = !!row?.snoozedUntil && Date.parse(row.snoozedUntil) <= now;
  const unread = eligible ? Math.max(info ? above(info.answers, seen) : 0, row?.unread ?? 0, due ? 1 : 0) : 0;
  const newest = info?.newest ?? 0;
  const done = row?.settled === true && newest <= (row.doneUpTo ?? row.seen ?? v?.base ?? 0);
  return { root, eligible, unread, done, newest };
}

/** One chat's read / unread / done, the same for the web and the phone. `person`: the caller knows a person is in it
 *  (the phone line for a talk it started), for when Hermes' database doesn't have it yet. */
export function stateOf(profile: string, session: string, o: { person?: boolean; now?: number } = {}): ChatTruth {
  const v = view(profile), root = v?.rootOf.get(session) ?? session;
  return truth(v, root, filing.get(filing.talkId(profile, root)), o.now ?? Date.now(), !!o.person);
}
/** Every chat of one profile that the database or the filing knows, by root session. `person`: roots the caller
 *  vouches for (see stateOf). */
export function statesOf(profile: string, o: { person?: Set<string>; now?: number } = {}): Map<string, ChatTruth> {
  const v = view(profile), now = o.now ?? Date.now(), rows = filing.all(), head = `h:${profile}:`, out = new Map<string, ChatTruth>();
  const ids = new Set<string>(v?.roots.keys() ?? []);
  for (const k of Object.keys(rows)) if (k.startsWith(head)) ids.add(v?.rootOf.get(k.slice(head.length)) ?? k.slice(head.length));
  for (const id of o.person ?? []) ids.add(id);
  for (const root of ids) out.set(root, truth(v, root, rows[head + root], now, !!o.person?.has(root)));
  return out;
}
/** One profile's chats read once, for a caller that asks about many of them, the ones statesOf leaves out too (the
 *  phone's list holds every scheduled run: asking stateOf for each opened the database 16,000 times on the owner's OS and
 *  it answered nothing for five minutes, 2026-12-05). The answer for a chat is stateOf's. */
export function stateReader(profile: string, o: { now?: number } = {}): (session: string, person?: boolean) => ChatTruth {
  const v = view(profile), now = o.now ?? Date.now(), rows = filing.all();
  return (session, person = false) => {
    const root = v?.rootOf.get(session) ?? session;
    return truth(v, root, rows[filing.talkId(profile, root)], now, person);
  };
}
/** statesOf for a caller with its own time budget (the phone line's door, server/app-line/line-filing-adapter.ts): null
 *  when the database can't be read within `waitMs`, so "couldn't read" is never taken for "nothing there". */
export function statesWithin(profile: string, waitMs: number, o: { person?: Set<string>; now?: number } = {}): Map<string, ChatTruth> | null {
  const v = view(profile, waitMs);
  if (!v) return null;
  const now = o.now ?? Date.now(), rows = filing.all(), head = `h:${profile}:`, out = new Map<string, ChatTruth>();
  const ids = new Set<string>(v.roots.keys());
  for (const k of Object.keys(rows)) if (k.startsWith(head)) ids.add(v.rootOf.get(k.slice(head.length)) ?? k.slice(head.length));
  for (const id of o.person ?? []) ids.add(id);
  for (const root of ids) out.set(root, truth(v, root, rows[head + root], now, !!o.person?.has(root)));
  return out;
}

/** The newest answer saved in these sessions of one profile (a chat and its continuations), 0 if none or unreadable. */
export function newestAnswer(profile: string, sessions: string[]): number {
  const v = view(profile);
  if (!v) return 0;
  return Math.max(0, ...sessions.map((s) => v.roots.get(v.rootOf.get(s) ?? s)?.newest ?? 0));
}

// When a Working mark made from saved rows runs out, the list is told again (no new row would tell it).
let expires = Infinity;

/** Every chat that has a mark, is done or is pinned, by profile (under its root and each session it continued in), each
 *  agent's counts, and each profile's newest message id. */
export const marks = (now = Date.now()): Marks => marksOf(now, null);
/** marks() for a look (the phone's Channels page), which writes nothing: no profile's starting point is filed, a
 *  restored database isn't started over, no room is loaded (peekOf), and a database that's busy isn't waited on past
 *  `until` (one wait for every profile together). A profile none of that can be said for has no chat unread or done;
 *  Working and Needs you still show. */
export const peek = (now = Date.now(), until = Date.now() + PEEK_MS): Marks => marksOf(now, until);
const PEEK_MS = 50;
function marksOf(now: number, until: number | null): Marks {
  const look = until !== null;
  const out: Marks = { chats: bare(), agents: bare(), tops: bare() };
  let soonest = Infinity;
  const rows = filing.all(), away: string[] = [];
  for (const { id: profile } of config.hermes.profiles) {
    const read: { v: View | null; tip: Map<string, Tip> | null } | null = mirror.serving() ? (({ view: v, tips: tip }) => ({ v, tip }))(copied(profile) ?? { view: null, tips: null }) : open(profile, (db, sh) => {
      const v = look ? peekOf(profile, db, sh) : viewOf(profile, db, sh);
      return { v, tip: v ? tipsOf(db, sh, v, now) : null };
    }, look ? Math.max(0, until - Date.now()) : undefined);
    // (not read yet, or its database isn't there now: what was last read stands, and it's said to be out of reach)
    if (mirror.serving() && (mirror.copyOf(stateDb(profile))?.gone || (!read?.v && existsSync(stateDb(profile))))) away.push(profile);
    const v = read?.v ?? null, act = activity.of(profile, now), head = `h:${profile}:`;
    const root = (sid: string) => v?.rootOf.get(sid) ?? sid;
    const working = new Set([...act.working].map(root)), waiting = new Set([...act.waiting].map(root));
    const ended = new Map<string, number>();
    for (const [sid, at] of act.endedAt) ended.set(root(sid), Math.max(at, ended.get(root(sid)) ?? 0));
    const chats = bare<ChatState>(), counts = { new: 0, needs: 0, working: 0, unread: 0 };
    const ids = new Set<string>([...working, ...(read?.tip?.keys() ?? [])]);
    for (const [id, r] of v?.roots ?? []) if (r.answers.length) ids.add(id);
    for (const k of Object.keys(rows)) if (k.startsWith(head)) ids.add(root(k.slice(head.length)));
    for (const id of ids) {
      const row = rows[head + id], t = truth(v, id, row, now, false);
      const tip = read?.tip?.get(id);
      let busy = false;
      if (tip && typeof tip.ts === "number" && now / 1000 - tip.ts < WORKING_S && (ended.get(id) ?? 0) <= tip.ts * 1000) {
        if (tip.role === "user" || tip.role === "tool" || tip.calls) { busy = true; soonest = Math.min(soonest, (tip.ts + WORKING_S) * 1000); }
      }
      if (t.unread > 0) counts.unread++;
      const mark: Mark | undefined = waiting.has(id) ? "needs" : working.has(id) || busy ? "working" : t.unread > 0 ? "new" : undefined;
      if (!mark && !t.done && !row?.pin) continue;
      const st: ChatState = { ...(mark ? { mark } : {}), ...(t.done ? { done: true as const } : {}), ...(row?.pin ? { pinned: true as const } : {}) };
      for (const part of v?.roots.get(id)?.parts ?? [id]) chats[part] = st;
      chats[id] = st;
      if (mark === "new") counts.new++; else if (mark === "needs") counts.needs++; else if (mark === "working") counts.working++;
    }
    out.chats[profile] = chats;
    out.agents[profile] = counts;
    if (v) out.tops[profile] = v.top;
  }
  if (!look) expires = soonest; // (the Crew list's own reading keeps its timer)
  if (away.length) out.away = away;
  return out;
}

// ── changing a chat's record (the web's side; the phone line changes the same records) ──
/** The chat a change is for: it must be in Hermes' database (a made-up id leaves no record behind). */
function chatFor(profile: string, session: string) {
  profileOk(profile);
  sessionOk(session);
  if (mirror.serving()) {
    const copy = mirror.copyOf(stateDb(profile)), v = view(profile);
    if (!copy || !v) busy();
    // (not in what was last read: gone or made up, unless that's from before now, when it may only be new)
    if (!copy!.table.rows.has(session)) { if (Date.now() - copy!.at > 3000) busy(); fail("That conversation isn't there any more.", 404); }
    const root = v!.rootOf.get(session) ?? session;
    return { v: v!, root, id: filing.talkId(profile, root), row: filing.get(filing.talkId(profile, root)) };
  }
  // the session first: a made-up or deleted one is turned away before the view is built (which can file a starting point
  // or start a restored database over)
  const got = open(profile, (db, sh) => (db.prepare("select 1 from sessions where id = ?").get(session) ? { v: viewOf(profile, db, sh) } : { v: null }));
  if (!got) busy();
  if (!got!.v) fail("That conversation isn't there any more.", 404);
  const v = got!.v!, root = v.rootOf.get(session) ?? session;
  return { v, root, id: filing.talkId(profile, root), row: filing.get(filing.talkId(profile, root)) };
}
const upToOk = (upTo: unknown, top: number) => {
  if (!Number.isSafeInteger(upTo) || (upTo as number) < 0) bad("Say what was read.");
  return Math.min(upTo as number, top); // never past what's there
};
const due = (row: filing.Filing | undefined) => !!row?.snoozedUntil && Date.parse(row.snoozedUntil) <= Date.now();
const unsnooze = (row: filing.Filing | undefined) => (row?.snoozedUntil === undefined ? undefined : null);

// The changes themselves, the same from the web and the phone (each side checks its own input first).
function readOf(v: View | null, row: filing.Filing | undefined, upTo: number, how: "read" | "seen"): filing.Filing {
  const to = Math.min(upTo, v?.top ?? upTo), seen = Math.max(row?.seen ?? v?.base ?? 0, to);
  const keepMark = how === "seen" && (row?.unread ?? 0) > 0 && to <= (row?.unreadAt ?? -1);
  return { seen, ...(keepMark ? {} : { unread: undefined, unreadAt: undefined }), ...(how === "read" || due(row) ? { snoozedUntil: unsnooze(row) } : {}) };
}
function doneOf(v: View | null, root: string, row: filing.Filing | undefined, on: boolean, upTo?: number): filing.Filing {
  if (!on) return { settled: false, doneUpTo: undefined };
  const seen = Math.max(row?.seen ?? v?.base ?? 0, upTo ?? v?.roots.get(root)?.newest ?? 0);
  return { settled: true, seen, doneUpTo: seen, unread: undefined, unreadAt: undefined, snoozedUntil: unsnooze(row) };
}
/** The record change "read up to `upTo`" makes. `how`: "read" is the owner saying so (it clears an unread mark too);
 *  "seen" is a screen showing it (an unread mark set after the newest thing shown stays). */
export const readChange = (profile: string, row: filing.Filing | undefined, upTo: number, how: "read" | "seen" = "read") => readOf(view(profile), row, upTo, how);
/** The record change a phone's read makes: read up to `upTo`, the Hermes id of the newest row the phone had on screen.
 *  The phone line has one call for looking and for "Mark read", so it can't clear the owner's unread mark from behind:
 *  a mark set when the chat already had an answer newer than `upTo` stays (the web's unreadAt rule, at the chat's own
 *  newest answer then rather than the profile's newest id, since the phone sees one chat). */
export function phoneReadChange(profile: string, session: string, upTo: number): filing.Filing {
  const v = view(profile), root = v?.rootOf.get(session) ?? session, row = filing.get(filing.talkId(profile, root));
  const change = readOf(v, row, upTo, "read");
  if (!((row?.unread ?? 0) > 0) || row?.unreadAt === undefined) return change;
  let markedAt = 0; // the chat's newest answer when the mark was set
  for (const a of v?.roots.get(root)?.answers ?? []) if (a <= row.unreadAt) markedAt = a;
  if (upTo >= markedAt) return change;
  const { unread: _u, unreadAt: _a, ...keep } = change;
  return keep;
}
/** The record change of the owner's unread mark, or null for a chat that can't be unread (not one a person is in). */
export function unreadChange(profile: string, session: string, o: { person?: boolean } = {}): filing.Filing | null {
  const v = view(profile), root = v?.rootOf.get(session) ?? session, row = filing.get(filing.talkId(profile, root));
  if (!truth(v, root, row, Date.now(), !!o.person).eligible) return null;
  return { unread: Math.max(1, row?.unread ?? 0), unreadAt: v?.top ?? row?.seen ?? 0, settled: undefined, snoozedUntil: null };
}
/** The record change of done (read up to `upTo`, or to the newest answer there now) or not done. */
export function doneChange(profile: string, session: string, on: boolean, upTo?: number): filing.Filing {
  const v = view(profile), root = v?.rootOf.get(session) ?? session;
  return doneOf(v, root, filing.get(filing.talkId(profile, root)), on, upTo);
}

/** Read up to `upTo` (a Hermes message id: the newest thing a screen showed). See readChange for `how`. */
export function read(profile: string, session: string, upTo: number, how: "read" | "seen" = "read") {
  const { v, id, row } = chatFor(profile, session);
  return filing.update(id, readOf(v, row, upToOk(upTo, v.top), how), "web");
}
/** The owner's unread mark (only on a chat a person is in). */
export function unread(profile: string, session: string) {
  const { v, root, id, row } = chatFor(profile, session);
  if (!truth(v, root, row, Date.now(), false).eligible) fail("Only a conversation you're in can be unread.", 409);
  return filing.update(id, { unread: Math.max(1, row?.unread ?? 0), unreadAt: v.top, settled: undefined, snoozedUntil: null }, "web");
}
/** Done (read up to `upTo`, and put away until an answer above it), or not done. */
export function done(profile: string, session: string, on: boolean, upTo?: number) {
  const { v, root, id, row } = chatFor(profile, session);
  return filing.update(id, doneOf(v, root, row, on, on ? upToOk(upTo, v.top) : undefined), "web");
}
export function pin(profile: string, session: string, on: boolean) {
  const { id } = chatFor(profile, session);
  return filing.update(id, { pin: on || undefined }, "web");
}

/** What Read all did: how many chats it read, and the agents whose chats couldn't be read just now (their database was
 *  busy or unreadable: nothing of theirs was marked; `retry` says to try again in a moment). */
export type ReadAllResult = { read: number; skipped: { profile: string; name: string }[]; retry?: true };

/** Every unread chat of the profiles in `upTo` read, each up to its `upTo` (the newest id the list on screen had for it),
 *  whatever mark it shows: one write, one change heard. A profile the screen had no snapshot for is left alone. */
function readMany(upTo: Record<string, number>): ReadAllResult {
  const changes: [string, filing.Filing][] = [], now = Date.now(), rows = filing.all(), skipped: ReadAllResult["skipped"] = [];
  for (const { id: profile, name } of config.hermes.profiles) {
    if (!Object.hasOwn(upTo, profile)) continue;
    const v = view(profile);
    if (!v) { if (existsSync(stateDb(profile))) skipped.push({ profile, name: name || profile }); continue; } // no database: no chats
    const to = upToOk(upTo[profile], v.top);
    for (const [root, t] of statesOf(profile, { now })) {
      if (!t.eligible || t.unread === 0) continue;
      changes.push([filing.talkId(profile, root), readOf(v, rows[filing.talkId(profile, root)], to, "read")]);
    }
  }
  const read = filing.updateMany(changes, "web").length;
  return { read, skipped, ...(skipped.length ? { retry: true as const } : {}) };
}
/** Every chat of one agent with a new reply, read up to `upTo` (what the list on screen had). */
export function readAll(profile: string, upTo: unknown): ReadAllResult {
  profileOk(profile);
  if (!Number.isSafeInteger(upTo)) bad("Say what was read.");
  return readMany({ [profile]: upTo as number });
}
/** Every agent's chats with a new reply, read (the Crew panel's "Read all"), each up to what the list on screen had. */
export function readEverything(upTo: unknown): ReadAllResult {
  if (!upTo || typeof upTo !== "object" || Array.isArray(upTo)) bad("Say what was read.");
  const got = bare<number>();
  for (const [k, n] of Object.entries(upTo as object)) { if (!Number.isSafeInteger(n)) bad("Say what was read."); got[k] = n as number; }
  return readMany(got);
}

/** One change from the web's list: { seen: id } from a chat on screen, { read: true, upTo } or { read: false },
 *  { done: true, upTo } or { done: false }, { pinned: boolean }. */
export function change(profile: string, session: string, b: any) {
  if (b?.seen !== undefined) read(profile, session, b.seen, "seen");
  else if (b?.read === true) read(profile, session, b.upTo, "read");
  else if (b?.read === false) unread(profile, session);
  else if (typeof b?.done === "boolean") done(profile, session, b.done, b.upTo);
  else if (typeof b?.pinned === "boolean") pin(profile, session, b.pinned);
  else bad("Nothing to change.");
  return { ok: true };
}

// ── telling the Crew list ─────────────────────────────────
const inCrew = (w: string) => w === "agents" || w.startsWith("comms:") || w.startsWith("channel:"); // (a channel on screen: src/lib/notify.tsx)
const pending = new Map<string, ReturnType<typeof setTimeout>>();
function told(profile: string) {
  if (pending.has(profile)) return;
  pending.set(profile, setTimeout(() => { pending.delete(profile); tell(inCrew, "crew-chats", { profile }); }, 400));
}
filing.onChange((id) => { const m = /^h:([^:]+):/.exec(id); if (m) told(m[1]); });
activity.onChange(told);

/** Each profile's starting point, taken before the server answers its first request (server/index.ts) and on every Crew
 *  live pass after (a profile added later, a database that was busy), so a reply that comes before anyone opens the list
 *  still counts. A database that's busy is tried again on the next pass. */
const primed = new Set<string>();
export function prime() {
  for (const { id } of config.hermes.profiles) {
    if (primed.has(id)) continue;
    if (filing.startOf(id) !== undefined) { primed.add(id); continue; }
    if (open(id, (db) => filing.start(id, () => topOf(db)), 0) !== null) primed.add(id); // (one lookup, never waited for)
  }
}

// Called by Crew live's pass every second (server/crew-live.ts): while a tab is in Crew, a profile whose database moved,
// and Working marks that ran out, are told. One `max(id)` per profile, at most every LOOK_MS, never waiting on a busy
// database. A profile looked at for the first time since a tab came into Crew is told too: the list's first read and
// this first look can straddle a reply.
const LOOK_MS = 2000;
const tops = new Map<string, number>();
let lastLook = 0;
export function watch(now = Date.now()) {
  prime();
  if (![...showing()].some(inCrew)) { tops.clear(); return; }
  if (now - lastLook < LOOK_MS) return;
  lastLook = now;
  const look = (id: string, hi: number | null | undefined) => {
    if (hi === null || hi === undefined) return;
    if (tops.get(id) !== hi) told(id);
    tops.set(id, hi);
  };
  for (const { id } of config.hermes.profiles) {
    if (mirror.serving()) void readChats(id, true).then(() => look(id, mirror.copyOf(stateDb(id))?.top), () => {}); // (busy: the next look)
    else look(id, open(id, (db) => topOf(db), 50));
  }
  if (now >= expires) { expires = Infinity; for (const { id } of config.hermes.profiles) told(id); }
}
