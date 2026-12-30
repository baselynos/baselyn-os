// One agent's chats as its Hermes database has them: which sessions are one chat, each chat's answers above the starting
// point, and the turns still under way. What they come to (read, unread, done, the marks) is server/chat-marks.ts.
// Only what's handed in is read (an open database, a starting point, the rooms' own sessions), so the thread that reads
// for a serving OS (server/hermes-worker.ts) and a script reading for itself do exactly the same.
import type { DatabaseSync } from "node:sqlite";
import { personal } from "../src/lib/chat-sources.ts";
import { hermesChains, HIDDEN_SOURCES } from "./hermes-chains.ts";
import type { Table } from "./hermes-sessions.ts";

const hidden = [...HIDDEN_SOURCES];
export const WORKING_S = 15 * 60; // a turn with nothing new saved for this long isn't still going (a restart killed it)

// ── the messages table's columns ──────────────────────────
export type Shape = { answer: string; shown: string; same: string };
/** Which columns this Hermes has (it adds some between versions), as the conditions built on them. */
export const shapeOf = (db: DatabaseSync): Shape => shapeFrom((db.prepare(COLUMNS).all() as { name: string }[]).map((r) => r.name));
export const COLUMNS = "select name from pragma_table_info('messages')";
/** The same, from the column names themselves (whoever reads through hermes-mirror.ts has no database of its own). */
export function shapeFrom(names: string[]): Shape {
  const m = new Set(names);
  const shown = [
    m.has("active") ? (m.has("compacted") ? "(m.active = 1 or m.compacted = 1)" : "m.active = 1") : "1", // never a rewound row
    m.has("display_kind") ? "coalesce(m.display_kind, '') not in ('hidden', 'internal_notification', 'model_switch')" : "1",
    m.has("_compressed_summary") ? "coalesce(m._compressed_summary, 0) = 0" : "1",
  ].join(" and ");
  // an answer: the agent's words with no tool call in the same row (a row that calls tools is a step, not the reply)
  const answer = `m.role = 'assistant' and coalesce(m.content, '') <> '' and coalesce(m.tool_calls, '') in ('', '[]', 'null') and ${shown}`;
  // Hermes' own display rule for one logical message (hermes_state_messages.py _display_dedupe_key): the same role, words,
  // time and tool fields. Compressing a chat copies its newest turns into the continuation (and compaction into the next
  // generation) under new ids; those copies are the same answer, counted once, at the id it first had.
  const same = ["role", "content", "timestamp", "tool_call_id", "tool_calls", "tool_name"].filter((c) => m.has(c))
    .map((c) => (c === "role" || c === "timestamp" ? `m.${c} = c.${c}` : `m.${c} is c.${c}`)).join(" and ");
  return { answer, shown, same };
}
export const topOf = (db: DatabaseSync) => (db.prepare("select max(id) as n from messages").get() as { n: number | null }).n ?? 0;

// ── the chats and their answers ───────────────────────────
// answers: each answer once, by the id it first had in this chat (a compression copy counts under its original's id)
export type Root = { eligible: boolean; parts: string[]; answers: number[]; newest: number };
export type View = { top: number; base: number; roots: Map<string, Root>; rootOf: Map<string, string> };
// `view`: the chats as they were last read, for `key`. `table`: which reading of the sessions its chains are made of
// (hermes-sessions.ts version, and the rooms). `bySid`: each session's answers above `base`, read up to `scanned`;
// `how`: the chat each session was in and how often it was rewound when its answers were read. `epoch`: which database.
export type Read = { key: string; table: string; epoch: number; view: View; scanned: number; bySid: Map<string, number[]>; how: Map<string, string> };

/** The chats as they are now, from the last reading of them (`had`) and what's new since. `rooms`: the sessions rooms made
 *  for this agent. */
export function chatsOf(last: Read | undefined, db: DatabaseSync, sh: Shape, sessions: Table, top: number, base: number, rooms: Set<string>): Read {
  let had = last;
  const table = `${base}|${sessions.epoch}|${sessions.version}|${[...rooms].join()}`, key = `${top}|${table}`;
  // another database in this one's place (a restore, whatever its newest id), one that went backwards, or another starting
  // point: nothing read before holds
  if (had && (had.epoch !== sessions.epoch || had.view.base !== base || top < had.scanned)) had = undefined;
  if (had?.key === key) return had;

  // the chains: which sessions are one chat, which chats a person is in. Made again only when a session they're made of
  // changed; a message saved in a chat, or an agent's own run, leaves them as they are.
  let { roots, rootOf } = had?.view ?? { roots: new Map<string, Root>(), rootOf: new Map<string, string>() };
  const bySid = had?.bySid ?? new Map<string, number[]>(), how = had?.how ?? new Map<string, string>();
  const again: string[] = [], moved = new Set<string>(); // sessions whose answers are read again; chats whose answers changed
  const whole = had?.table !== table;
  if (whole) {
    roots = new Map(); rootOf = new Map();
    for (const { root, parts } of hermesChains([...sessions.rows.values()].filter((r) => !HIDDEN_SOURCES.has(r.source)))) {
      const ids = parts.map((p) => p.id);
      const room = ids.some((id) => rooms.has(id));
      roots.set(root.id, { eligible: personal(root.source) && !room, parts: ids, answers: [], newest: 0 });
      for (const id of ids) rootOf.set(id, root.id);
      for (const p of parts) {
        const now = `${root.id}|${p.rewind_count ?? 0}`, was = how.get(p.id);
        if (was !== undefined && was !== now) again.push(p.id); // rewound, or part of another chat since
        how.set(p.id, now);
      }
    }
  }
  // the answers above the starting point, by session: only what's new since the last look is read, and a session that was
  // rewound or continued from its own start.
  // An answer the chat already had (a copy compression made) is counted under the first id it had, below the starting
  // point too. Asked only within the chat's own sessions.
  const firsts = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  const firstOf = (sid: string, id: number) => {
    const parts = roots.get(rootOf.get(sid) ?? "")?.parts ?? [sid];
    let q = firsts.get(sid);
    if (!q) firsts.set(sid, q = db.prepare(`select min(m.id) as f from messages c join messages m on ${sh.same}
      where c.id = ? and m.id < c.id and m.session_id in (${parts.map(() => "?").join(",")}) and ${sh.answer}`));
    return (q.get(id, ...parts) as { f: number | null } | undefined)?.f ?? id;
  };
  const take = (got: { sid: string; id: number }[]) => {
    for (const r of got) { const f = firstOf(r.sid, r.id), l = bySid.get(r.sid); if (l) l.push(f); else bySid.set(r.sid, [f]); moved.add(rootOf.get(r.sid) ?? r.sid); }
  };
  const scanned = had?.scanned ?? base;
  const answers = `select m.session_id as sid, m.id as id from messages m join sessions s on s.id = m.session_id
    where m.id > ? and m.id <= ? and ${sh.answer} and s.source not in (${hidden.map(() => "?").join(",")})`;
  if (again.length) {
    const one = db.prepare(`${answers} and m.session_id = ? order by m.id`);
    for (const sid of again) { bySid.delete(sid); take(one.all(base, scanned, ...hidden, sid) as { sid: string; id: number }[]); }
  }
  if (top > scanned) take(db.prepare(`${answers} order by m.id`).all(scanned, top, ...hidden) as { sid: string; id: number }[]);
  if (whole) for (const sid of bySid.keys()) moved.add(rootOf.get(sid) ?? sid);
  for (const id of moved) {
    const r = roots.get(id);
    if (!r) continue;
    r.answers = [...new Set(r.parts.flatMap((sid) => bySid.get(sid) ?? []))].sort((a, b) => a - b);
    r.newest = r.answers.at(-1) ?? 0;
  }
  const view: View = { top, base, roots, rootOf };
  return { key, table, epoch: sessions.epoch, view, scanned: top, bySid, how };
}

// ── turns under way ───────────────────────────────────────
/** A chat's newest saved step: whose it is, whether it calls a tool, and when. */
export type Tip = { role: string; calls: boolean; ts: number | null };
// The newest saved step of each chat in the last WORKING_S: the first row of that window is found by id (ids grow with
// time), so this reads only the window, however busy the profile.
function since(db: DatabaseSync, top: number, cutoff: number) {
  const at = db.prepare("select id, timestamp as ts from messages where id >= ? order by id limit 1");
  let lo = 1, hi = top + 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2), r = at.get(mid) as { id: number; ts: number | null } | undefined;
    if (!r) hi = mid; else if ((r.ts ?? 0) >= cutoff) hi = mid; else lo = r.id + 1;
  }
  return lo;
}
export function tipsOf(db: DatabaseSync, sh: Shape, v: View, now: number): Map<string, Tip> {
  const from = since(db, v.top, now / 1000 - WORKING_S);
  const rows = db.prepare(`select m.session_id as sid, m.role, m.tool_calls as calls, m.timestamp as ts from messages m join sessions s on s.id = m.session_id
    where m.id >= ? and m.role in ('user', 'assistant', 'tool') and ${sh.shown} and s.source not in (${hidden.map(() => "?").join(",")}) order by m.id`).all(from, ...hidden) as { sid: string; role: string; calls: string | null; ts: number | null }[];
  const tip = new Map<string, Tip>();
  for (const r of rows) tip.set(v.rootOf.get(r.sid) ?? r.sid, { role: r.role, calls: r.role === "assistant" && !["", "[]", "null"].includes(r.calls ?? ""), ts: r.ts });
  return tip;
}

