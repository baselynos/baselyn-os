// Crew search — one full-text index over every crew conversation, so the owner can type a word and click through every
// place it was said, grouped by conversation (Crew → Search).
//   Sources, read-only: each Hermes profile's state.db (<hermes>/state.db for Mira, <hermes>/profiles/<p>/state.db for
//   the rest; opened readOnly, never written) and the OS's own rooms (data/rooms/*.json, archived ones too).
//   Index, app-owned: data/crew-search.sqlite. `docs` holds one row per message (who, when, cleaned text) and an FTS5
//   trigram table indexes it, so any substring of 3+ characters is an index lookup (find-in-page semantics).
//   Fresh every minute and on demand: each session carries a signature, so unchanged sessions are skipped, a session
//   that grew gets only its new rows, and one that was rewound or edited is re-read whole.
// In: every conversation a person had with an agent: OS chats, Discord, iMessage, CLI, council runs… (user and
//   assistant text). A Hermes session and its compression continuations are one conversation, as Crew shows them.
// Out: cron / subagent / acp / system / webhook runs (the Crew chat list hides them too), delegated sub-agent sessions,
//   the per-member "Group: …" sessions behind rooms (the room itself is indexed), tool calls and tool output,
//   compaction summaries and internal notifications. Secret-shaped values are redacted before anything is stored.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as yieldToServer } from "node:timers/promises";
import { config, DATA, HERMES_HOME as HERMES } from "./config.ts";
import { hermesChains, HIDDEN_SOURCES, listed } from "./hermes-chains.ts";
import { tableOf, type Sess } from "./hermes-sessions.ts";
import { blockTitle, STORED_CONTENT_SQL, storedContent, storedWords, stripBlocks } from "./chat-blocks.ts";
import { knownNotes } from "./chat-note.ts";
import { firstForwardTitle, forwardReader, onForwardHistoryChange, receiptVersion } from "./forward-history.ts";
import { forwardWords, mayHoldForward, sourceNames, type ForwardView } from "../src/lib/forward-proof.ts";
import { sentTo } from "./sent-blocks.ts";
import * as projects from "./projects.ts";
import { redact } from "./redact.ts";
import { every } from "./timers.ts";
import { countHits, matcher, parseTerms, snippet } from "../src/lib/crew-find.ts";
import * as features from "./features.ts";

const stateDb = (p: string) => (p === "default" ? join(HERMES, "state.db") : join(HERMES, "profiles", p, "state.db"));
const ROOMS = join(DATA, "rooms");
const VERSION = "8"; // Unverified forward-shaped owner rows no longer supply search excerpts.
// bump when what gets indexed changes: the index is rebuilt from scratch (2: the OS's brief and chat note come off; 3: and a project's "where we left off"; 4: that one only when the OS recorded sending it; 5: Hermes' picture messages read whole on Node 22, which an older index counted as read and skipped)
const MAX_TEXT = 60_000; // per message; a pasted log past this is still found by its first 60k characters
const FULL = 200, AROUND = 2, RANGE = 300, MAX_SHOWN = 800; // conversation view folding (see conversation())
const profiles = () => config.hermes.profiles.filter((p) => !config.fleet.hide.includes(p.id.toLowerCase()));
const nameOf = (id: string) => (id === "bruce" ? config.instance.owner : config.hermes.profiles.find((p) => p.id === id)?.name ?? id);
const iso = (t: number | null) => (t ? new Date(t * 1000).toISOString() : null);
const hash = (s: string) => createHash("sha1").update(s).digest("base64url").slice(0, 16);
const notFound = (m: string) => Object.assign(new Error(m), { code: 404 });

// ── index ────────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "crew-search.sqlite");
// it holds the same words as Hermes' own state.db files (mode 600), so it's private too; SQLite's -wal/-shm copy the mode
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000; pragma synchronous = normal;");
db.exec("create table if not exists meta (k text primary key, v text)");
if ((db.prepare("select v from meta where k = 'version'").get() as { v: string } | undefined)?.v !== VERSION) {
  db.exec("drop table if exists docs_fts; drop table if exists docs; drop table if exists parts; drop table if exists convos; delete from meta;");
}
db.exec(`
  -- one per conversation as Crew shows it: a Hermes session with its compression continuations, or a room
  create table if not exists convos (key text primary key, kind text not null, profile text, sid text not null, title text not null,
    source text not null, started real, last real, archived integer not null default 0);
  create index if not exists convos_source on convos(source, key);
  -- one per source unit (a Hermes session row, a room file) with the signature that says whether it changed
  create table if not exists parts (key text primary key, convo text not null, sig text not null, hi integer not null default 0, n integer not null default 0);
  create index if not exists parts_convo_key on parts(convo, key);
  create table if not exists docs (id integer primary key, part text not null, convo text not null, mid text not null, role text not null,
    who text not null, at real, ord real not null, h text not null, cut integer not null default 0, text text not null, forward text);
  create index if not exists docs_convo on docs(convo, ord);
  create index if not exists docs_part on docs(part);
  create index if not exists docs_dup on docs(convo, h);
  create virtual table if not exists docs_fts using fts5(text, content='docs', content_rowid='id', tokenize='trigram');
  create trigger if not exists docs_ai after insert on docs begin insert into docs_fts(rowid, text) values (new.id, new.text); end;
  create trigger if not exists docs_ad after delete on docs begin insert into docs_fts(docs_fts, rowid, text) values ('delete', old.id, old.text); end;
`);
db.prepare("insert or replace into meta (k, v) values ('version', ?)").run(VERSION);

const S = {
  part: db.prepare("select convo, sig, hi, n from parts where key = ?"),
  parts: db.prepare("select key from parts where substr(key, 1, length(?)) = ?"),
  putPart: db.prepare("insert into parts (key, convo, sig, hi, n) values (?, ?, ?, ?, ?) on conflict(key) do update set convo = excluded.convo, sig = excluded.sig, hi = excluded.hi, n = excluded.n"),
  dropPart: db.prepare("delete from parts where key = ?"),
  markRemoving: db.prepare("update parts set sig = 'removing', hi = 0, n = 0 where key = ?"),
  dropDocs: db.prepare("delete from docs where part = ?"),
  trimDocs: db.prepare("delete from docs where id in (select id from docs where part = ? limit 32)"),
  partPage: db.prepare("select key from parts where key > ? and key < ? order by key limit 128"),
  convoPage: db.prepare("select key, title, source, started, last, archived, sid from convos where key > ? and key < ? order by key limit 128"),
  cronPage: db.prepare("select key from convos where source = 'cron' and key > ? order by key limit 128"),
  partsOf: db.prepare("select key from parts where convo = ? and key > ? order by key limit 128"),
  putDoc: db.prepare("insert into docs (part, convo, mid, role, who, at, ord, h, cut, text, forward) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
  dup: db.prepare("select 1 from docs where convo = ? and h = ? and part != ? limit 1"),
  putConvo: db.prepare(`insert into convos (key, kind, profile, sid, title, source, started, last, archived) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
    on conflict(key) do update set kind = excluded.kind, profile = excluded.profile, sid = excluded.sid, title = excluded.title,
    source = excluded.source, started = excluded.started, last = excluded.last, archived = excluded.archived`),
  dropConvo: db.prepare("delete from convos where key = ?"),
  getMeta: db.prepare("select v from meta where k = ?"),
  putMeta: db.prepare("insert or replace into meta (k, v) values (?, ?)"),
};
const tx = <T>(fn: () => T): T => { db.exec("begin"); try { const r = fn(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } };
const dropPart = (key: string) => { S.dropDocs.run(key); S.dropPart.run(key); };

// ── what gets stored ─────────────────────────────────────
// Secret-shaped values never reach the index: redact() (server/redact.ts) runs on every message before it's stored.
// Hermes wraps what the owner sends (gateway origin JSON, image descriptions, "[the owner] " speaker tags) and injects
// notices as user turns. Keep the words, drop the wrapping; skip turns nobody typed.
const SPEAKER = /(^|\n)\[([A-Z][\w.'-]{0,30}(?: [A-Z][\w.'-]{0,30})?)\] /g;
const NOISE = /^\[(CONTEXT COMPACTION|ASYNC DELEGATION COMPLETE|IMPORTANT: Background process|SYSTEM:)/;
// `brief`: whether a project brief may come off this message (server/chat-blocks.ts): where the caller knows the position,
// only a chat's first owner message, or any message of a project chat; the phone line passes false for history Crew's
// own reader (server/comms.ts messageTurns) has already taken the OS's blocks off. `sent`: the "where we left off" blocks
// the OS recorded sending this conversation (server/sent-blocks.ts); only exactly those come off.
export function cleanHermes(role: string, raw: string, { brief = true, sent }: { brief?: boolean; sent?: ReadonlySet<string> } = {}): { text: string; who: string | null } | null {
  // a message sent with a picture is stored as serialized parts (in state.db, behind Hermes' sentinel): its words are its
  // text parts
  let t = storedWords(raw).replace(/\r\n/g, "\n"), who: string | null = null;
  if (role === "user") {
    // the project brief, "where we left off" and the chat note the OS put in front: not the owner's words (server/chat-blocks.ts)
    t = stripBlocks(t, { notes: knownNotes(), brief, sent }).text;
    t = t.replace(/^Gateway message origin \(JSON data[^\n]*\n\{[^\n]*\}\n(?:Do not guess[^\n]*\n)?/, "")
      .replace(/\[The user sent an image~ Here's what I can see:\s*([\s\S]*?)\]\n\[If you need a closer look[^\n]*\]/g, (_, d: string) => `[Image: ${d.trim()}]`)
      .replace(/\[If you need a closer look[^\n]*\]\n?/g, "")
      .replace(/\[The user sent a document: '([^'\n]*)'[^\n]*\]/g, "[Document: $1]")
      .replace(SPEAKER, (_, pre: string, name: string) => { who ??= name; return pre; })
      .replace(/\(The user sent a message with no text content\)/g, "");
  }
  t = t.trim();
  return !t || NOISE.test(t) ? null : { text: t, who };
}

const limitText = (text: string) => text.length > MAX_TEXT
  ? { text: text.slice(0, MAX_TEXT).replace(/[\uD800-\uDBFF]$/, ""), cut: 1 } : { text, cut: 0 };
const shape = (text: string) => limitText(redact(text));

// ── Hermes profiles ──────────────────────────────────────
type Stats = { sessions: number; docs: number; rooms: number; errors: string[] };
type Pause = () => Promise<void>;
type Key = { key: string };
async function* batches<T extends Key>(q: ReturnType<DatabaseSync["prepare"]>, start: string, stop?: string) {
  for (let cursor = start; ; ) {
    const rows = (stop === undefined ? q.all(cursor) : q.all(cursor, stop)) as T[];
    if (!rows.length) return;
    for (const row of rows) yield row;
    cursor = rows.at(-1)!.key;
    await yieldToServer();
  }
}

async function eraseDocs(key: string, pause: Pause) {
  while (Number(S.trimDocs.run(key).changes) === 32) await pause();
}

async function erasePart(key: string, pause: Pause) {
  // Mark a partial index before deleting so an interrupted re-index never treats it as complete.
  S.markRemoving.run(key);
  await eraseDocs(key, pause);
  S.dropPart.run(key);
}
const cols = (src: DatabaseSync, table: string) =>
  new Set((src.prepare(`select name from pragma_table_info('${table}')`).all() as { name: string }[]).map((r) => r.name));

/** A session row's columns (a column this Hermes doesn't have reads as null), and the sources left out. */
function sessionSelect(sc: Set<string>, extraSources: readonly string[]) {
  const pick = (c: string) => (sc.has(c) ? c : `null as ${c}`);
  const hidden = [...HIDDEN_SOURCES].filter((source) => !extraSources.includes(source));
  return { hidden, columns: `id, source, ${["title", "display_name", "parent_session_id", "end_reason", "started_at", "last_activity_at", "ended_at",
    "message_count", "rewind_count", "hidden", "archived"].map(pick).join(", ")}, ${sc.has("model_config") ? "instr(coalesce(model_config, ''), '_delegate_from') > 0" : "0"} as dl`,
    shown: `source not in (${hidden.map(() => "?").join(", ")})` };
}
/** The chats' session rows of one profile, from the table the OS keeps (server/hermes-sessions.ts). Null when there's no
 *  saying what they are just now: never taken for an agent with no chats. */
export function sessionRows(file: string, extraSources: readonly string[] = []): Sess[] | null {
  const table = tableOf(file);
  return table && [...table.rows.values()].filter((s) => !HIDDEN_SOURCES.has(s.source) || extraSources.includes(s.source));
}

async function indexSessionRows(src: DatabaseSync, sc: Set<string>, extraSources: readonly string[]) {
  const { hidden, columns, shown } = sessionSelect(sc, extraSources);
  const query = src.prepare(`select ${columns} from sessions where ${shown} and id > ? order by id limit 256`);
  const rows: Sess[] = [];
  for (let cursor = ""; ; ) {
    const page = query.all(...hidden, cursor) as Sess[];
    rows.push(...page);
    if (page.length < 256) return rows;
    cursor = page.at(-1)!.id;
    await yieldToServer();
  }
}

/** Where each of these sessions is on the phone's talks list (server/app-line/talks.ts lists hermesChains of
 *  listHermesSessions with the same `extraSources`): its chat's first session, by hermesChains' own rules (a session
 *  continued from one ended by compression is that chat; the chat is there when one of its sessions is `listed`), or
 *  null when it isn't there (gone, hidden, a delegated run, a group's chat, a source the list leaves out). Read a
 *  session at a time, never the whole table, waiting at most `waitMs` on a busy database: null for all of them when it
 *  couldn't be read in that time (nobody can say). */
export function listedChats(profile: string, sessions: readonly string[], extraSources: readonly string[], waitMs: number): Map<string, string | null> | null {
  const file = stateDb(profile);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${Math.max(0, Math.floor(waitMs))}`);
    const sc = cols(db, "sessions"), { hidden, columns, shown } = sessionSelect(sc, extraSources);
    const one = db.prepare(`select ${columns} from sessions where id = ? and ${shown}`);
    const next = sc.has("parent_session_id") ? db.prepare(`select ${columns} from sessions where parent_session_id = ? and ${shown}`) : null;
    const get = (id: string) => one.get(id, ...hidden) as Sess | undefined;
    const out = new Map<string, string | null>();
    for (const sid of sessions) {
      if (out.has(sid)) continue;
      let root = get(sid);
      if (!root) { out.set(sid, null); continue; }
      for (let i = 0; i < 64 && root.parent_session_id; i++) {
        const up = get(root.parent_session_id);
        if (!up || up.end_reason !== "compression") break;
        root = up;
      }
      // the chat and every session continued from it: listed when one of them is (a continuation's way back to the
      // first runs through sessions ended by compression, as hermesChains walks it)
      let found = listed(root);
      const seen = new Set([root.id]), queue: [Sess, number][] = [[root, 0]];
      while (!found && queue.length && seen.size <= 512) {
        const [s, depth] = queue.shift()!;
        if (!next || s.end_reason !== "compression" || depth >= 63) continue;
        for (const k of next.all(s.id, ...hidden) as Sess[]) {
          if (seen.has(k.id)) continue;
          seen.add(k.id);
          if (listed(k)) { found = true; break; }
          queue.push([k, depth + 1]);
        }
      }
      out.set(sid, found ? root.id : null);
    }
    return out;
  } catch { return null; } finally { db?.close(); }
}

export function listHermesSessions(profile: string, extraSources: readonly string[] = []) {
  const file = stateDb(profile);
  if (!existsSync(file)) return [];
  const rows = sessionRows(file, extraSources);
  if (!rows) throw Object.assign(new Error("The chat list couldn't be read just now. Try again in a moment."), { code: 503 });
  return hermesChains(rows);
}

async function syncProfile(p: { id: string; name: string }, deep: boolean, st: Stats, pause: Pause) {
  const file = stateDb(p.id), prefix = `h:${p.id}:`;
  if (!existsSync(file)) return; // no history on this host (the Mac): nothing to add, and what's indexed stays
  const src = new DatabaseSync(file, { readOnly: true });
  try {
    const sc = cols(src, "sessions"), mc = cols(src, "messages");
    // a rebuilt Hermes database renumbers messages: start this profile over
    let gen = "";
    try { gen = String((src.prepare("select value from state_meta where key = 'db_file_generation'").get() as { value: string } | undefined)?.value ?? ""); } catch {}
    const was = (S.getMeta.get(`gen:${p.id}`) as { v: string } | undefined)?.v;
    const end = prefix.slice(0, -1) + ";";
    if (was !== undefined && was !== gen) for await (const { key } of batches(S.partPage, prefix, end)) await erasePart(key, pause);
    S.putMeta.run(`gen:${p.id}`, gen);

    const all = await indexSessionRows(src, sc, features.on("appLine") ? ["cron"] : []);
    const chains = hermesChains(all);
    // the messages Hermes shows: user + assistant text, live or compacted-for-display, never rewound or synthetic
    const w = ["role in ('user', 'assistant')", "content is not null", "content != ''"];
    if (mc.has("active")) w.push(mc.has("compacted") ? "(active = 1 or compacted = 1)" : "active = 1");
    if (mc.has("_compressed_summary")) w.push("coalesce(_compressed_summary, 0) = 0");
    if (mc.has("display_kind")) w.push("coalesce(display_kind, '') not in ('hidden', 'internal_notification', 'model_switch')");
    const count = src.prepare(`select count(*) n from messages where session_id = ? and id <= ? and ${w.join(" and ")}`);
    const rows = src.prepare(`select id, role, ${STORED_CONTENT_SQL}, timestamp from messages where session_id = ? and id > ? and ${w.join(" and ")} order by id limit ?`);
    // a session's first owner message: the one place a project brief rides in an ordinary chat (as Crew history reads it)
    const firstOwner = src.prepare(`select min(id) n from messages where session_id = ? and role = 'user' and ${w.join(" and ")}`);
    type Row = { id: number; role: string; content: string; timestamp: number | null };

    const seen = new Set<string>();
    for (const { root, parts } of chains) for (const s of parts) {
      await pause(); // a deep pass checks every session; keep answering requests meanwhile
      const key = prefix + s.id, convo = prefix + root.id;
      seen.add(key);
      const receipts = receiptVersion(p.id, root.id);
      const sig = [s.message_count, s.last_activity_at, s.rewind_count, s.ended_at, receipts].join("|");
      const old = S.part.get(key) as { convo: string; sig: string; hi: number; n: number } | undefined;
      if (!deep && old && old.sig === sig && old.convo === convo) continue;
      // Record the source before writing any cron documents so cleanup can find an interrupted import.
      if (root.source === "cron" && !old) S.putConvo.run(convo, "hermes", p.id, root.id, root.title ?? "",
        root.source, root.started_at, root.last_activity_at, root.archived ? 1 : 0);
      // grown: same rows as before up to the last one indexed → only read what's new; otherwise re-read the session
      let from = 0, n = 0;
      if (old && old.convo === convo && old.hi > 0 && old.sig.split("|").at(-1) === receipts
        && (count.get(s.id, old.hi) as { n: number }).n === old.n) { from = old.hi; n = old.n; }
      const first = Number((firstOwner.get(s.id) as { n: number | null } | undefined)?.n ?? NaN);
      const briefAnywhere = projects.isProjectChat(p.id, s.id, root.id);
      const read = forwardReader(p.id, root.id);
      const sent = sentTo(p.id, root.id); // (a continuation is its chain's: server/sent-blocks.ts)
      const pageSize = root.source === "cron" ? 32 : 128;
      let page = rows.all(s.id, from, pageSize) as Row[];
      if (from && !page.length && old!.sig === sig) continue; // the deep check found nothing new
      // A big session goes in pages with a pause between (the server keeps answering). The high-water mark moves with
      // every page and the signature is written with the last one, so an interrupted pass picks up where it stopped.
      if (!from) {
        if (old) await erasePart(key, pause);
        else await eraseDocs(key, pause);
      }
      for (;;) {
        const done = page.length < pageSize;
        tx(() => {
          for (const r of page) {
            from = Math.max(from, r.id); n++;
            const raw = storedContent(r.content) ?? "";
            const words = r.role === "user" ? storedWords(raw) : "";
            const view = r.role === "user" && read?.(words, r.id);
            if (!view && r.role === "user" && mayHoldForward(words)) continue;
            const display = view && { ...view, note: redact(view.note), quote: redact(view.quote) };
            const c = display ? { text: forwardWords(display), who: null } : cleanHermes(r.role, raw, { brief: briefAnywhere || r.id === first, sent });
            if (!c) continue;
            const { text, cut } = display ? limitText(c.text) : shape(c.text);
            const h = hash(`${r.role}\0${text}`);
            if (convo !== key && S.dup.get(convo, h, key)) continue; // a continuation replays the conversation's opening turns
            S.putDoc.run(key, convo, String(r.id), r.role, r.role === "user" ? c.who ?? config.instance.owner : p.name, r.timestamp ?? null, r.id, h, cut, text,
              display ? JSON.stringify({ ...display.source, sender: display.source.sender && redact(display.source.sender), noteLength: Math.min(text.length, display.note.length) }) : null);
            st.docs++;
          }
          S.putPart.run(key, convo, done ? sig : "partial", from, n);
        });
        if (done) break;
        await pause();
        page = rows.all(s.id, from, pageSize) as Row[];
      }
      st.sessions++;
    }

    // conversation rows (title, dates) — written only when something changed
    const have = new Map<string, Record<string, unknown>>();
    for await (const row of batches<Key & Record<string, unknown>>(S.convoPage, prefix, end)) have.set(row.key, row);
    for await (const { key } of batches(S.partPage, prefix, end)) if (!seen.has(key)) await erasePart(key, pause);
    for (const { root, parts: members } of chains) {
        await pause();
        const convo = prefix + root.id;
        // (a title Hermes made from the OS's chat note or project brief is no title: server/chat-blocks.ts)
        const named = (t: string | null) => (t && !blockTitle(t) ? t : "");
        const title = firstForwardTitle(p.id, root.id, stateDb(p.id)) || named(root.title) || [...members].reverse().map((m) => named(m.title)).find(Boolean) || named(root.display_name) || "";
        const last = Math.max(...members.map((m) => m.last_activity_at ?? m.ended_at ?? m.started_at ?? 0)) || null;
        const row = { title, source: root.source, started: root.started_at ?? null, last, archived: root.archived ? 1 : 0, sid: root.id };
        const h = have.get(convo);
        if (!h || Object.entries(row).some(([k, v]) => h[k] !== v)) S.putConvo.run(convo, "hermes", p.id, row.sid, row.title, row.source, row.started, row.last, row.archived);
        have.delete(convo);
    }
    for (const key of have.keys()) { S.dropConvo.run(key); await pause(); }
  } finally { src.close(); }
}

// ── rooms (data/rooms, app-owned) ────────────────────────
function syncRooms(st: Stats) {
  const seen = new Set<string>();
  for (const [dir, archived] of [[ROOMS, 0], [join(ROOMS, ".archive"), 1]] as const) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      const id = f.replace(/\.json$/, "");
      if (!f.endsWith(".json") || !/^[a-z0-9-]{4,40}$/.test(id)) continue;
      const key = `r:${id}`, abs = join(dir, f);
      seen.add(key);
      const stat = statSync(abs), sig = `${stat.mtimeMs}|${stat.size}|${archived}`;
      if ((S.part.get(key) as { sig: string } | undefined)?.sig === sig) continue;
      let r: any;
      try { r = JSON.parse(readFileSync(abs, "utf8")); } catch { continue; } // caught mid-write: next pass
      tx(() => {
        S.dropDocs.run(key);
        (r.messages ?? []).forEach((m: any, i: number) => {
          if (m.kind !== "message" || !String(m.text ?? "").trim()) return;
          const { text, cut } = shape(String(m.text).trim()), role = m.from === "bruce" ? "user" : "assistant";
          S.putDoc.run(key, key, String(m.id ?? i), role, typeof m.name === "string" && m.name ? m.name : nameOf(String(m.from)), Date.parse(m.at) / 1000 || null, i, hash(`${role}\0${text}`), cut, text, null);
          st.docs++;
        });
        S.putPart.run(key, key, sig, 0, 0);
        S.putConvo.run(key, "room", null, id, String(r.name ?? id), "room", Date.parse(r.createdAt) / 1000 || null, Date.parse(r.updatedAt) / 1000 || null, archived);
      });
      st.rooms++;
    }
  }
  tx(() => { for (const { key } of S.parts.all("r:", "r:") as { key: string }[]) if (!seen.has(key)) { dropPart(key); S.dropConvo.run(key); } });
}

// ── keeping it fresh ─────────────────────────────────────
let running: Promise<Stats> | null = null, lastRun = 0, lastDeep = 0, lastTook = 0, lastErrors: string[] = [];
async function run(): Promise<Stats> {
  const t0 = Date.now(), st: Stats = { sessions: 0, docs: 0, rooms: 0, errors: [] };
  // a full check every half hour catches a change Hermes made without touching a session's counters
  const deep = t0 - lastDeep > 30 * 60_000;
  let slice = Date.now();
  const pause: Pause = async () => { if (Date.now() - slice > 8) { await yieldToServer(); slice = Date.now(); } };
  if (!features.on("appLine")) {
    // Cron may be indexed even while the original Hermes DB is offline.
    for await (const { key } of batches(S.cronPage, "")) {
      for (let cursor = ""; ; ) {
        const parts = S.partsOf.all(key, cursor) as Key[];
        if (!parts.length) break;
        for (const part of parts) { await erasePart(part.key, pause); await pause(); }
        cursor = parts.at(-1)!.key;
      }
      S.dropConvo.run(key);
      await pause();
    }
  }
  if (!features.on("crewSearch")) return st;
  // an agent taken out of config.hermes.profiles (or hidden in fleet.hide) leaves the index with its history
  const keepIds = new Set(profiles().map((p) => p.id));
  for (const { profile } of db.prepare("select distinct profile from convos where kind = 'hermes'").all() as { profile: string }[]) {
    if (keepIds.has(profile)) continue;
    const pre = `h:${profile}:`;
    const end = pre.slice(0, -1) + ";";
    for await (const { key } of batches(S.partPage, pre, end)) { await erasePart(key, pause); await pause(); }
    for await (const { key } of batches(S.convoPage, pre, end)) { S.dropConvo.run(key); await pause(); }
  }
  for (const p of profiles()) {
    try { await syncProfile(p, deep, st, pause); } catch (e: any) { st.errors.push(`${p.name}: ${e?.message ?? e}`); }
  }
  try { syncRooms(st); } catch (e: any) { st.errors.push(`rooms: ${e?.message ?? e}`); }
  if (deep) lastDeep = t0;
  lastTook = Date.now() - t0; lastErrors = st.errors;
  if (st.errors.length) console.error("crew search:", st.errors.join("; "));
  return st;
}
export function sync() {
  return (running ??= run().finally(() => { running = null; lastRun = Date.now(); }));
}
// "Reindex now": wait out a pass already under way (it may have started before the change), then run a fresh one
export async function reindex() {
  if (running) await running.catch(() => {});
  return { ...(await sync()), index: status() };
}
const kick = () => { sync().catch((e) => console.error("crew search:", e)); };
let forwardRefresh: ReturnType<typeof setTimeout> | undefined;
onForwardHistoryChange(() => {
  if (forwardRefresh || !features.on("crewSearch")) return;
  forwardRefresh = setTimeout(() => {
    forwardRefresh = undefined;
    void reindex().catch(e => console.error("crew search:", e));
  }, 250).unref();
});
export function phoneSwitchChanged() {
  if (features.on("crewSearch") || !features.on("appLine")) void reindex().catch((e) => console.error("crew search:", e));
}
every("crew-search", "Crew search index", 60_000, async () => {
  const st = await sync(); // source errors are logged by run(); here they only mark the pass as partial
  const n = st.sessions + st.rooms;
  return { note: `${n} conversation${n === 1 ? "" : "s"} read${st.errors.length ? ` · ${st.errors.length} source error${st.errors.length === 1 ? "" : "s"}` : ""}`, warn: st.errors.length > 0 };
}, { first: 1500, what: "Reads new crew messages into the Crew → Search index",
  on: () => features.on("crewSearch") || (!features.on("appLine") && !!S.cronPage.get("")) });

export function status() {
  const c = db.prepare("select (select count(*) from docs) messages, (select count(*) from convos) conversations").get() as { messages: number; conversations: number };
  return { ...c, syncedAt: lastRun ? new Date(lastRun).toISOString() : null, building: !!running, took: lastTook, errors: lastErrors,
    scopes: profiles().map((p) => ({ id: p.id, name: p.name })) };
}

// ── queries ──────────────────────────────────────────────
// 3+ character terms go through the trigram index; shorter ones filter with LIKE (ASCII case-insensitive).
function matchSql(terms: string[], scope?: string) {
  const long = terms.filter((t) => [...t].length >= 3), short = terms.filter((t) => [...t].length < 3);
  const where: string[] = [], args: (string | number)[] = [];
  if (long.length) { where.push("docs_fts match ?"); args.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(" AND ")); }
  for (const t of short) { where.push("d.text like ? escape '\\'"); args.push(`%${t.replace(/[\\%_]/g, "\\$&")}%`); }
  const pre = scope === "rooms" ? "r:" : scope && profiles().some((p) => p.id === scope) ? `h:${scope}:` : "";
  if (pre) { where.push("substr(d.convo, 1, ?) = ?"); args.push(pre.length, pre); }
  return { from: long.length ? "docs_fts join docs d on d.id = docs_fts.rowid" : "docs d", where: where.join(" and "), args };
}

const meta = (c: any) => ({
  key: c.key as string, kind: c.kind as "hermes" | "room", profile: c.profile as string | null, agent: c.profile ? nameOf(c.profile) : null,
  sid: c.sid as string, title: (c.title as string) || null, source: c.source as string, startedAt: iso(c.started), lastAt: iso(c.last), archived: !!c.archived,
});

function indexedForward(text: string, metadata: unknown): ForwardView | undefined {
  if (typeof metadata !== "string") return;
  try {
    const { noteLength: n, ...source } = JSON.parse(metadata);
    if (!Number.isSafeInteger(n) || n < 0 || n > text.length) return;
    return { source, note: text.slice(0, n), quote: text.slice(n ? n + 2 : 0) };
  } catch { return; }
}

/** A search blurb belongs to one side of the forward. Do not label an outside excerpt with the owner's name. */
export function forwardExcerpt(view: ForwardView | undefined, re: RegExp | null) {
  if (!view) return;
  const { source, note, quote } = view;
  if (note && (countHits(note, re) || !quote)) return { text: note };
  return { text: quote, source: [source.sender, sourceNames[source.kind]].filter(Boolean).join(" · ") };
}

export function search(q: string, opts: { scope?: string; offset?: number; limit?: number } = {}) {
  if (Date.now() - lastRun > 20_000) kick(); // searching is a reason to catch up; this answer uses the index as it is
  const terms = parseTerms(q), offset = Math.max(0, opts.offset ?? 0), limit = Math.min(Math.max(1, opts.limit ?? 30), 100);
  const out = { q, terms, total: { sessions: 0, messages: 0 }, offset, limit, sessions: [] as any[], index: status() };
  if (!terms.length) return out;
  const m = matchSql(terms, opts.scope);
  const groups = db.prepare(`select c.*, x.n from (select d.convo, count(*) n from ${m.from} where ${m.where} group by d.convo) x
    join convos c on c.key = x.convo where c.source != 'cron' order by c.last desc, c.key`).all(...m.args) as any[];
  out.total = { sessions: groups.length, messages: groups.reduce((a, g) => a + g.n, 0) };
  const page = groups.slice(offset, offset + limit);
  if (!page.length) return out;
  const docs = db.prepare(`select d.id, d.convo, d.role, d.who, d.at, d.text, d.forward from ${m.from} where ${m.where} and d.convo in (${page.map(() => "?").join(", ")})
    order by d.ord, d.id`).all(...m.args, ...page.map((g) => g.key)) as any[];
  const re = matcher(terms), by = new Map<string, any[]>();
  for (const d of docs) by.set(d.convo, [...(by.get(d.convo) ?? []), d]);
  out.sessions = page.map((g) => {
    const mine = by.get(g.key) ?? [];
    return {
      ...meta(g), messages: g.n, hits: mine.reduce((a, d) => a + countHits(d.text, re), 0),
      snippets: mine.slice(0, 3).map((d) => {
        const excerpt = forwardExcerpt(indexedForward(d.text, d.forward), re);
        return { id: d.id, role: d.role, who: excerpt?.source ?? d.who, at: iso(d.at), parts: snippet(excerpt?.text ?? d.text, re) };
      }),
    };
  });
  return out;
}

// One conversation, for reading with every match highlighted. Short ones come whole; long ones come as the matching
// messages with AROUND messages either side, and the rest as gaps the browser can open (after/before = the ord bounds).
export function conversation(key: string, q: string, range: { after?: number; before?: number } = {}) {
  const c = db.prepare("select * from convos where key = ?").get(key);
  if (!c) throw notFound("That conversation isn't in the index (it may have been removed).");
  const terms = parseTerms(q), ranged = range.after !== undefined || range.before !== undefined;
  const cond = ["convo = ?"], args: (string | number)[] = [key];
  if (range.after !== undefined) { cond.push("ord > ?"); args.push(range.after); }
  if (range.before !== undefined) { cond.push("ord < ?"); args.push(range.before); }
  const all = db.prepare(`select id, ord from docs where ${cond.join(" and ")} order by ord, id`).all(...args) as { id: number; ord: number }[];
  let hits = new Set<number>();
  if (terms.length) {
    const m = matchSql(terms);
    hits = new Set((db.prepare(`select d.id from ${m.from} where ${m.where} and d.convo = ?`).all(...m.args, key) as { id: number }[]).map((r) => r.id));
  }
  const keep = new Uint8Array(all.length);
  if (ranged) keep.fill(1, 0, RANGE);
  else if (all.length <= FULL) keep.fill(1);
  else if (!hits.size) keep.fill(1, Math.max(0, all.length - 60));
  all.forEach((r, i) => { if (hits.has(r.id)) keep.fill(1, Math.max(0, i - AROUND), i + AROUND + 1); });
  let shown = 0;
  keep.forEach((k, i) => { if (k && ++shown > MAX_SHOWN) keep[i] = 0; });

  const ids = all.filter((_, i) => keep[i]).map((r) => r.id), rows = new Map<number, any>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const r of db.prepare(`select id, mid, role, who, at, cut, text, forward from docs where id in (${chunk.map(() => "?").join(", ")})`).all(...chunk) as any[]) rows.set(r.id, r);
  }
  const items: any[] = [];
  let gap: { gap: number; after: number | null; before: number | null } | null = null;
  for (let i = 0; i < all.length; i++) {
    const r = all[i];
    if (!keep[i]) { gap ??= { gap: 0, after: i ? all[i - 1].ord : range.after ?? null, before: null }; gap.gap++; continue; }
    if (gap) { items.push({ ...gap, before: r.ord }); gap = null; }
    const d = rows.get(r.id);
    const forwarded = indexedForward(d.text, d.forward);
    items.push({ ...(forwarded && { forwarded }), id: d.id, mid: d.mid, role: d.role, who: d.who, at: iso(d.at), text: d.text, cut: !!d.cut, hit: hits.has(d.id) });
  }
  if (gap) items.push({ ...gap, before: range.before ?? null });
  // hits past MAX_SHOWN stay folded; the browser says so rather than counting them as reachable
  return { convo: meta(c), terms, total: all.length, hits: hits.size, shownHits: ids.filter((id) => hits.has(id)).length, items };
}

/** Message-level results for the phone. Apply filters and pagination in SQLite before reading full message text. */
export function findMessages(terms: string[], opts: { profiles: string[]; rooms: boolean; sources?: string[]; excludedSources?: string[]; appKeys?: string[]; appOnly?: boolean; withoutApp?: boolean; since?: number; until?: number; offset: number; limit: number }) {
  if (!terms.length) return { count: 0, rows: [] };
  if (Date.now() - lastRun > 20_000) kick();
  const m = matchSql(terms);
  const sql = `from ${m.from} join convos c on c.key = d.convo where ${m.where}
    and (c.profile in (select value from json_each(?)) or (? and c.kind = 'room'))
    and (case when ? then (c.source = 'bwapp' or c.key in (select value from json_each(?)))
              when ? then (c.source != 'bwapp' and c.key not in (select value from json_each(?)))
              else 1 end)
    and (? or c.source in (select value from json_each(?)))
    and c.source not in (select value from json_each(?))
    and (? is null or d.at >= ?) and (? is null or d.at <= ?)`;
  const args = [...m.args, JSON.stringify(opts.profiles), Number(opts.rooms),
    Number(!!opts.appOnly), JSON.stringify(opts.appKeys ?? []), Number(!!opts.withoutApp), JSON.stringify(opts.appKeys ?? []),
    Number(!opts.sources), JSON.stringify(opts.sources ?? []), JSON.stringify(opts.excludedSources ?? []), opts.since ?? null, opts.since ?? null, opts.until ?? null, opts.until ?? null];
  const count = Number(db.prepare(`select count(*) n ${sql}`).get(...args)?.n ?? 0);
  const rows = db.prepare(`select c.*, d.mid, d.role, d.at, d.text, d.forward ${sql} order by d.at desc, d.id desc limit ? offset ?`)
    .all(...args, opts.limit, opts.offset).map((r) => ({ ...meta(r), mid: String(r.mid), from: r.role === "user" ? "you" as const : "agent" as const,
      at: iso(r.at as number | null), text: String(r.text), forwarded: indexedForward(String(r.text), r.forward) }));
  return { count, rows };
}

export function latestMessage(talk: string) {
  const row = db.prepare("select text from docs where convo = ? order by ord desc limit 1").get(talk);
  return typeof row?.text === "string" ? row.text : null;
}
