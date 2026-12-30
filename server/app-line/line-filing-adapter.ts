// The one place the phone line's door (server/app-line/line-filing.ts) reaches the Crew list's read / unread / done
// rules. The rules are chat-marks.ts's own (statesWithin / phoneReadChange / unreadChange / doneChange), written through
// chat-filing.ts with origin "phone", as server/app-line/talks.ts does for the OS's own talks. What this file adds is the
// line's boundary:
//   - The line is the security boundary between a phone and this machine: it vouches for the Hermes sessions a phone may
//     see (its history rule: the owner's own chats, nothing archived or hidden). A chat (a compression chain, filed under
//     its root) counts, and its record is written, only when the line's ref holds EVERY part of it. A chain the ref holds
//     only some of is one the line didn't vouch for whole: the talk gets no state here and nothing is written for it.
//   - A read names the Hermes row the phone had on screen. It must be a row of a session in the ref; a copy compression
//     made of an earlier row stands for that earlier row (the id it first had).
//   - Every write carries the revision of the talk's record the line's press was made on (`rev`): a record that changed
//     since (a newer mark on the web, or anywhere) wins, and the write is refused as stale.
//   - One request reads each agent's chains once, within a time budget checked before each chat it reads or writes; a
//     database that's locked or unreadable, or counts that couldn't be read, are `busy` (try again), never an empty
//     answer or a zero.
// Nothing here writes to Hermes' files: its database is only ever opened read-only.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { stateDb } from "../comms.ts";
import { sessionRows } from "../crew-search.ts";
import { hermesChains } from "../hermes-chains.ts";
import { tableOf } from "../hermes-sessions.ts";
import { forwardHistoryTitle } from "../forward-history.ts";
import * as filing from "../chat-filing.ts";
import { doneChange, phoneReadChange, statesWithin, unreadChange, type ChatTruth } from "../chat-marks.ts";

/** person: the line started this talk from a phone (an `a:` talk), so a person is in it even before Hermes saved it. */
export type TalkRef = { profile: string; sessions: string[]; person?: boolean };
/** marked: the owner has done something with this talk on the OS already (read, unread or done there): the line's
 *  carry-over of its own old marks (filing.ts) leaves such a talk alone. */
export type TalkState = { unread: number; done: boolean; settled: boolean | null; eligible: boolean; rev: string; marked: boolean; title?: string };
/** What one talk came to: its state, "busy" (try again), "none" (this OS can't speak for it), or a refusal. */
export type Outcome = { state: TalkState } | { busy: true } | { none: true } | { refused: "stale" | "row" | "late" };

const BUDGET_MS = 1500, COPIES = 200;
type View = {
  db: DatabaseSync; rootOf: Map<string, string>; parts: Map<string, string[]>; have: Set<string>;
  truths?: Map<string, ChatTruth> | null; vouched: Set<string>; same: string;
};

/** One request's reads: each agent's database opened once, its chains read once, everything within the budget. */
export class Request {
  readonly deadline: number;
  private views = new Map<string, View | "busy" | "none">();
  private now: () => number;
  constructor(budget = BUDGET_MS, now = Date.now) { this.now = now; this.deadline = now() + budget; }
  get late() { return this.now() >= this.deadline; }

  private view(profile: string): View | "busy" | "none" {
    const had = this.views.get(profile);
    if (had) return had;
    const file = stateDb(profile);
    let out: View | "busy" | "none";
    if (!existsSync(file)) out = "none";
    else {
      let db: DatabaseSync | null = null;
      try {
        db = new DatabaseSync(file, { readOnly: true });
        const table = tableOf(file), listed = sessionRows(file); // (what the OS last read of it: line-filing.ts asked for that first)
        if (!table || !listed) throw new Error("busy");
        const cols = (t: string) => new Set((db!.prepare(`select name from pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name));
        const mc = cols("messages");
        const rootOf = new Map<string, string>(), parts = new Map<string, string[]>();
        for (const { root, parts: p } of hermesChains(listed)) {
          parts.set(root.id, p.map((s) => s.id));
          for (const s of p) rootOf.set(s.id, root.id);
        }
        const have = new Set(table.rows.keys());
        // Hermes' own rule for one logical message (chat-marks.ts `same`): a compression copy has the same fields
        const same = ["role", "content", "timestamp", "tool_call_id", "tool_calls", "tool_name"].filter((c) => mc.has(c))
          .map((c) => (c === "role" || c === "timestamp" ? `c.${c} = m.${c}` : `c.${c} is m.${c}`)).join(" and ");
        out = { db, rootOf, parts, have, vouched: new Set(), same };
        db = null;
      } catch { out = "busy"; } finally { db?.close(); }
    }
    this.views.set(profile, out);
    return out;
  }

  close() { for (const v of this.views.values()) if (typeof v === "object") v.db.close(); this.views.clear(); }

  /** The chats a ref holds whole, or why it can't be spoken for. Sessions Hermes doesn't have are left out; sessions it
   *  has outside any chat (hidden, a room's part) can never be unread and have no record.
   *  A chat Hermes continued from a hidden session is filed under that hidden root's id, but its parts are only the
   *  visible sessions (hermesChains): the hidden root's own messages are never counted, read or written through it. */
  private cover(ref: TalkRef): { v: View; roots: string[]; outside: boolean } | "busy" | "none" {
    if (this.late) return "busy";
    const v = this.view(ref.profile);
    if (typeof v === "string") return v;
    const mine = new Set(ref.sessions), roots = new Set<string>();
    let outside = false;
    for (const sid of ref.sessions) {
      if (!v.have.has(sid)) continue;
      const root = v.rootOf.get(sid);
      if (!root) { outside = true; continue; }
      roots.add(root);
    }
    for (const root of roots) if (!v.parts.get(root)!.every((p) => mine.has(p))) return "none"; // not vouched for whole
    if (!roots.size && !outside) return "none";
    if (ref.person) for (const root of roots) v.vouched.add(root);
    return { v, roots: [...roots], outside };
  }

  /** Each chat's counts, read once per request within what's left of the budget; null when they couldn't be read. */
  private truths(profile: string, v: View) {
    if (v.truths === undefined) v.truths = this.late ? null : statesWithin(profile, Math.max(1, this.deadline - this.now()), { person: v.vouched });
    return v.truths;
  }

  /** The talk's state now, its revision included. */
  state(ref: TalkRef): Outcome {
    const c = this.cover(ref);
    if (c === "busy") return { busy: true };
    if (c === "none") return { none: true };
    const truths = this.truths(ref.profile, c.v);
    if (!truths) return { busy: true }; // the counts couldn't be read: never an empty answer
    let unread = 0, eligible = false, done = c.roots.length > 0, settled: boolean | null = null, marked = false;
    for (const root of c.roots) {
      const t = truths.get(root);
      if (!t || this.late) return { busy: true };
      const row = filing.get(filing.talkId(ref.profile, root));
      unread += t.unread;
      eligible ||= t.eligible;
      done &&= t.done;
      if (row?.settled === true) settled = true;
      else if (row?.settled === false && settled === null) settled = false;
      marked ||= row?.seen !== undefined || row?.unread !== undefined || row?.settled !== undefined;
    }
    const title = c.roots.length === 1 ? forwardHistoryTitle(ref.profile, c.roots[0], c.v.db) : undefined;
    return { state: { unread: Math.min(9999, unread), done, settled, eligible, rev: revOf(ref.profile, c.roots), marked,
      ...(title && { title }) } };
  }

  /** Write a change on every chat the ref holds whole, if the record is still the one the press was made on. Every
   *  change is worked out first (within the budget, chat by chat), then written at once: out of time, nothing is. A
   *  change that landed but whose state couldn't be read back is `busy`; the line asks again before its next write. */
  private write(ref: TalkRef, rev: string, change: (v: View, roots: string[]) => [string, filing.Filing][] | "row" | "busy"): Outcome {
    const c = this.cover(ref);
    if (c === "busy") return { busy: true };
    if (c === "none") return { none: true };
    if (rev !== revOf(ref.profile, c.roots)) return { refused: "stale" };
    const changes = change(c.v, c.roots);
    if (changes === "busy") return { busy: true };
    if (changes === "row") return { refused: "row" };
    // …and compared once more under the write lock, on the records read again from disk: a mark another server
    // process made since the check above (a deploy runs two for a moment) wins too
    if (filing.updateMany(changes, "phone", (get) => rev === revOf(ref.profile, c.roots, get)) === null) return { refused: "stale" };
    c.v.truths = undefined; // the counts are read again for the answer
    return this.state(ref);
  }
  /** One change per chat, each made only while there's time left. */
  private each(roots: string[], one: (root: string) => [string, filing.Filing][] | "busy"): [string, filing.Filing][] | "busy" {
    const out: [string, filing.Filing][] = [];
    for (const root of roots) {
      if (this.late) return "busy";
      const got = one(root);
      if (got === "busy") return "busy";
      out.push(...got);
    }
    return out;
  }

  /** Seen up to the row the phone had on screen: one of the ref's sessions, or a copy of a row that is. */
  read(ref: TalkRef, upTo: number, rev: string) {
    return this.write(ref, rev, (v, roots) => {
      const row = v.db.prepare("select session_id as sid from messages where id = ?").get(upTo) as { sid: string } | undefined;
      const root = row && ref.sessions.includes(row.sid) ? v.rootOf.get(row.sid) : undefined;
      // a row of one of the talk's chats; a row of a session outside every chat (hidden, a room's part) reads nothing,
      // and beside a chat it is refused: it says nothing about what of that chat reached the screen
      if (!row || !ref.sessions.includes(row.sid) || (root ? !roots.includes(root) : roots.length > 0)) return "row";
      const first = root ? this.original(v, v.parts.get(root)!, upTo) : upTo;
      return this.each(roots, (r) => [[filing.talkId(ref.profile, r), phoneReadChange(ref.profile, r, first)]]);
    });
  }

  /** "Mark all read" pressed at `at` (seconds): each chat seen up to its newest row saved by then (never a copy made later). */
  readAt(ref: TalkRef, at: number, rev: string) {
    return this.write(ref, rev, (v, roots) => this.each(roots, (r) => {
      const parts = v.parts.get(r)!;
      const rows = v.db.prepare(`select id from messages where session_id in (${parts.map(() => "?").join(",")}) and timestamp <= ?
        order by id desc limit ${COPIES}`).all(...parts, at) as { id: number }[];
      for (const { id } of rows) if (this.original(v, parts, id) === id) return [[filing.talkId(ref.profile, r), phoneReadChange(ref.profile, r, id)]];
      return [];
    }));
  }

  /** "Mark unread" on the talk's newest chat; nothing for a talk no person is in. */
  unread(ref: TalkRef, rev: string) {
    return this.write(ref, rev, (v, roots) => {
      const truths = this.truths(ref.profile, v);
      if (!truths || this.late) return "busy";
      const newest = [...roots].sort((a, b) => (truths.get(b)?.newest ?? 0) - (truths.get(a)?.newest ?? 0))[0];
      const change = newest && unreadChange(ref.profile, newest, { person: ref.person });
      return change ? [[filing.talkId(ref.profile, newest), change]] : [];
    });
  }

  /** Done (read up to its newest answer, as counted for this request), or brought back, on every chat the ref holds whole. */
  settle(ref: TalkRef, on: boolean, rev: string) {
    return this.write(ref, rev, (v, roots) => {
      const truths = this.truths(ref.profile, v);
      if (!truths) return "busy";
      return this.each(roots, (r) => [[filing.talkId(ref.profile, r), doneChange(ref.profile, r, on, on ? truths.get(r)?.newest : undefined)]]);
    });
  }

  /** The id a row first had in its chat: a compression copy of an earlier row stands for that row. */
  private original(v: View, parts: string[], id: number) {
    const got = v.db.prepare(`select min(c.id) as f from messages m join messages c on ${v.same}
      where m.id = ? and c.id <= m.id and c.session_id in (${parts.map(() => "?").join(",")})`).get(id, ...parts) as { f: number | null } | undefined;
    return got?.f ?? id;
  }
}

/** A short revision of the records a talk's chats have: any change to one of them changes it. */
export function revOf(profile: string, roots: string[], get: (id: string) => filing.Filing | undefined = filing.get) {
  const rows = [...roots].sort().map((r) => [r, get(filing.talkId(profile, r)) ?? null]);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16);
}

// ── what changed without anyone pressing anything ──────────────────────────────

/** The database's newest message id, or undefined when it can't be read just now (never waits on a busy one). */
export function topOf(profile: string) {
  const file = stateDb(profile);
  if (!existsSync(file)) return undefined;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("pragma busy_timeout = 0");
    return (db.prepare("select max(id) as n from messages").get() as { n: number | null }).n ?? 0;
  } catch { return undefined; } finally { db?.close(); }
}

/** The soonest snooze still to run out on a chat, after `after` (ms), and the agents whose snoozes run out by `now`. */
export function snoozes(after: number, now: number) {
  let next = Infinity;
  const due = new Set<string>();
  for (const [id, row] of Object.entries(filing.all())) {
    const at = Date.parse(row.snoozedUntil ?? "");
    if (!id.startsWith("h:") || !(at > after)) continue;
    if (at <= now) due.add(id.split(":")[1]); else next = Math.min(next, at);
  }
  return { next, due };
}
