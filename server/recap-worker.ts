// The thread that counts for the year recap (started by server/recap.ts). An agent's database can be gigabytes, and the
// facts a recap needs are in every row of it, so they're counted once, a small lot of rows at a time with a rest after
// each, and only what's new is read the next time. What it keeps is its own small database (data/recap/counts.db):
// numbers by day, by hour and by which of a few listed words was in it (habits.ts), never what was said. A person, a chat
// and a message are fingerprints there (made with a key only this OS has), because Hermes copies a chat's last turns into
// the next session when it makes room, and a copy isn't a second message. Whose a message is, is settled by
// server/recap-people.ts, once everything is counted: the OS itself only reads the owner's numbers.
// The agents' databases are only ever read.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import { STORED_CONTENT_SQL, storedContent } from "./chat-blocks.ts";
import { APPLESS, called, PEOPLE_SQL, settle } from "./recap-people.ts";
import { habits, laughs, madeRoom, sayings, TALK_SOURCES, typed, words } from "./recap-words.ts";
import { kindOf } from "../src/lib/recap/words.ts";

export type Job = { counts: string; timezone: string; owner: string; agents: { id: string; file: string }[] };
export type Said = { at: number; of: number } | { done: true; read: number; missed: string[] };

const LOT = 400, WAIT_MS = 250, REST_MOST = 250, SILENCE_S = 15 * 60, WOKEN_S = 3 * 60, DAY_S = 86_400, PLACES = 4000, MARKS = 6;
const LAYOUT = 4; // (another number: the file is made afresh, and everything is counted again)
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Print = (...parts: (string | number)[]) => number;
/** What makes a fingerprint: the words and a key kept beside the counts, so a list of names or numbers tried one by one
 *  finds nobody without it. */
function printer(file: string): Print {
  let key = "";
  try { key = readFileSync(file, "utf8"); } catch { /* the first time */ }
  if (key.length !== 64) writeFileSync(file, key = randomBytes(32).toString("hex"), { mode: 0o600 });
  return (...parts) => Number(createHash("sha1").update(`${key}\u0000${parts.join("\u0000")}`).digest().readBigUInt64BE(0) >> 11n);
}
/** The counts. Kept another way, with another key or for another owner, they're no use: the files go, with everything that
 *  was in them, and it starts again. (Emptying the tables would leave the old rows in the file.) */
export function open(file: string, owner = "", print = printer(`${file}.key`)) {
  const use = () => { const db = new DatabaseSync(file); db.exec("pragma journal_mode = wal; pragma synchronous = normal; pragma busy_timeout = 2000;"); return db; };
  const kind = print("counts", LAYOUT, owner.trim().toLowerCase());
  let db = use(), was: number | undefined;
  try { was = (db.prepare("select k from kind").get() as { k: number } | undefined)?.k; } catch { /* another layout, or a new file */ }
  if (was !== kind) {
    db.close();
    for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
    db = use();
    db.exec("create table kind (k integer not null)"); db.prepare("insert into kind (k) values (?)").run(kind);
  }
  db.exec(`create table if not exists seen (k integer primary key);
    create table if not exists told (k integer, t real, m integer, primary key (k, t)) without rowid;
    create table if not exists mark (agent text, id integer, k integer not null, primary key (agent, id)) without rowid;
    create table if not exists going (agent text, chat integer, who text not null, since real not null, last real not null, steps integer not null, live integer not null, primary key (agent, chat)) without rowid;
    create table if not exists tally (year integer, agent text, kind text, key text, n real not null, primary key (year, agent, kind, key)) without rowid;
    create table if not exists settled (year integer, agent text, kind text, key text, n real not null, primary key (year, agent, kind, key)) without rowid;
    ${PEOPLE_SQL}`);
  return db;
}
/** The day, hour and minute on the owner's clock. (Asked once per quarter hour: every zone keeps to quarters.) */
export function clock(timezone: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const kept = new Map<number, { year: number; day: string; minute: number }>();
  return (seconds: number) => {
    const q = Math.floor(seconds / 900);
    let b = kept.get(q);
    if (!b) {
      const p = Object.fromEntries(f.formatToParts(new Date(q * 900_000)).map((x) => [x.type, x.value]));
      b = { year: Number(p.year), day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
      if (kept.size > 50_000) kept.clear();
      kept.set(q, b);
    }
    const minute = b.minute + Math.floor((seconds - q * 900) / 60);
    return { year: b.year, day: b.day, hour: Math.floor(minute / 60), minute };
  };
}
/** A time somebody could have written at: a row with anything else in it is left out, and only that row. */
const real = (t: unknown): t is number => typeof t === "number" && t > 978_307_200 && t < Date.now() / 1000 + 2 * DAY_S;

type Row = { id: number; sid: string; role: string; t: number; tool: string | null; call: string | null; sent: string | null; hidden: number; woke: number; calls: number; content: unknown };
type Session = { source: string; t: number; uid: string | null; type: string | null; chat: string | null; thread: string | null; parent: string | null; key: string | null; before: string | null };
/** Where a row was said. `from` is the source at the top: a helper's run belongs to the chat that asked for it. */
type Place = { source: string; from: string; root: string; chat: number; piece: number; /** the one account in it, or whoever opened it */ who: string; app: string; uid: string; shared: boolean; private: boolean; start: number; again: boolean };
/** What an agent is on in one chat: whose it is, since when, the last thing done for it, and its steps. */
type Going = { who: string; since: number; last: number; steps: number; live: boolean };

export async function count(job: Job, say: (s: Said) => void = () => {}) {
  const print = printer(`${job.counts}.key`), own = open(job.counts, job.owner, print), at = clock(job.timezone);
  const tag = (kind: "n" | "u", app: string, who: string) => kind + print(kind, app, who).toString(36);
  /** A row as it is in an agent's database now: another number when it's another row, or says something else. */
  const rowIn = (db: DatabaseSync) => {
    const q = db.prepare("select session_id as sid, role, timestamp as t, tool_call_id as call, substr(coalesce(content, ''), 1, 4000) as text from messages where id = ?");
    return (id: number) => { const r = q.get(id) as Record<string, unknown> | undefined; return r && print(String(r.sid), String(r.role), String(r.t), String(r.call), String(r.text)); };
  };
  const first = own.prepare("insert or ignore into seen (k) values (?)");
  const more = own.prepare("insert into tally (year, agent, kind, key, n) values (?, ?, ?, ?, ?) on conflict do update set n = n + excluded.n");
  const most = own.prepare("insert into tally (year, agent, kind, key, n) values (?, ?, ?, ?, ?) on conflict do update set n = max(n, excluded.n)");
  // the same words from the same person in the same chat: one message stored twice when it has the chat app's own number
  // for it twice, or when they're close together and nothing says they're two. Close is half a minute; a day for a
  // sentence nobody types twice, and for one that was stored in a bunch (copies are, with a new time on them all)
  const before = own.prepare("select 1 from told where k = @k and ((m is not null and m = @m) or (abs(t - @t) <= @near and (m is null or @m is null))) limit 1");
  const tell = own.prepare("insert or ignore into told (k, t, m) values (?, ?, ?)");
  const mark = own.prepare("insert or replace into mark (agent, id, k) values (?, ?, ?)"), marks = own.prepare("select id, k from mark where agent = ? order by id desc");
  const unmark = own.prepare("delete from mark where agent = ? and id > ?"), oldMarks = own.prepare(`delete from mark where agent = @a and id not in (select id from mark where agent = @a order by id desc limit ${MARKS})`);
  const person = own.prepare("insert into person (k, app, own) values (?, ?, ?) on conflict do update set own = max(own, excluded.own)");
  const link = own.prepare("insert into link (name, id, n) values (?, ?, 1) on conflict do update set n = n + 1");
  const fresh = (k: number) => Number(first.run(k).changes) > 0;
  const known = own.prepare("select 1 from seen where k = ?");
  const missed: string[] = [];
  let read = 0;

  // how far there is to go, so the page can say how far along it is
  const plan = job.agents.flatMap((a) => {
    if (!existsSync(a.file)) return [];
    try {
      const db = new DatabaseSync(a.file, { readOnly: true });
      try {
        db.exec(`pragma busy_timeout = ${WAIT_MS}`);
        const top = (db.prepare("select max(id) as n from messages").get() as { n: number | null }).n ?? 0;
        // on from the last row that's still the one it was. None is when another database is in its place: then from its
        // start (what was counted before is known, and isn't counted twice)
        const row = rowIn(db);
        const from = (marks.all(a.id) as { id: number; k: number }[]).find((m) => row(m.id) === m.k)?.id ?? 0;
        return [{ ...a, top, from, rows: (db.prepare("select count(*) as n from messages where id > ?").get(from) as { n: number }).n }];
      } finally { db.close(); }
    } catch { missed.push(a.id); return []; }
  });
  const of = plan.reduce((sum, a) => sum + a.rows, 0); // (rows, not ids: some agents' ids jump by billions)
  say({ at: 0, of });

  for (const a of plan) {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(a.file, { readOnly: true });
      db.exec(`pragma busy_timeout = ${WAIT_MS}`);
      const cols = (t: string) => new Set((db!.prepare(`select name from pragma_table_info('${t}')`).all() as { name: string }[]).map((r) => r.name));
      const m = cols("messages"), s = cols("sessions"), has = (list: Set<string>, name: string) => (list.has(name) ? name : "null");
      const hidden = [m.has("display_kind") ? "coalesce(display_kind, '') in ('hidden', 'internal_notification', 'model_switch')" : "0",
        m.has("_compressed_summary") ? "coalesce(_compressed_summary, 0) <> 0" : "0"].join(" or ");
      const woke = m.has("display_kind") ? "coalesce(display_kind, '') = 'internal_notification'" : "0";
      const sessionOf = db.prepare(`select s.source, s.started_at as t, ${["user_id as uid", "chat_type as type", "chat_id as chat", "thread_id as thread", "parent_session_id as parent", "session_key as key"].map((c) => { const [name, as] = c.split(" as "); return `${s.has(name) ? `s.${name}` : "null"} as ${as}`; }).join(", ")},
        ${s.has("parent_session_id") && s.has("end_reason") ? "(select p.end_reason from sessions p where p.id = s.parent_session_id)" : "null"} as before from sessions s where s.id = ?`);
      const rows = db.prepare(`select id, session_id as sid, role, timestamp as t, tool_name as tool, tool_call_id as call, ${has(m, "platform_message_id")} as sent, (${hidden}) as hidden, (${woke}) as woke,
        case when role = 'assistant' and coalesce(tool_calls, '') not in ('', '[]', 'null') then 1 else 0 end as calls,
        case when role in ('user', 'assistant') then ${STORED_CONTENT_SQL.replace(/ as content$/, "")} end as content
        from messages where id > ? and id <= ? order by id limit ${LOT}`);
      const next = db.prepare("select session_id as sid, role, timestamp as t from messages where id > ? and id <= ? order by id limit 40"), rowNow = rowIn(db);

      const asksIn = db.prepare("select count(*) as n from (select 1 from messages where session_id = ? and role = 'user' limit 2)");

      // a session is looked up when a row of it turns up, never the whole table
      const places = new Map<string, Place>();
      const place = (sid: string): Place => {
        const kept = places.get(sid);
        if (kept) return kept;
        const it = sessionOf.get(sid) as Session | undefined;
        let top = it, root = sid;
        for (let i = 0; i < 500 && top?.parent && (top.before === "compression" || top.source === "subagent"); i++) {
          const up = sessionOf.get(top.parent) as Session | undefined;
          if (!up) break;
          root = top.parent; top = up;
        }
        const source = it?.source ?? "", app = APPLESS.has(source) ? "" : source, uid = it?.uid ? tag("u", app, it.uid) : "";
        const mine = app === "" && (source !== "bwapp" || !it?.uid || it.uid === "bwapp-owner");
        // (a group can give everybody a chat of their own with the agent: its key ends with whose it is, and Hermes puts no
        // name on anything in it, so a bracket there is their own)
        const shared = app !== "" && it?.type !== "dm" && !(it?.uid && it.key?.endsWith(`:${it.uid}`));
        // one question in a terminal and nothing after it is a script's, or another agent's: nobody sat there
        const script = source === "cli" && !it?.parent && (asksIn.get(sid) as { n: number }).n < 2;
        const p: Place = { source, from: top?.source ?? "", root, app, uid, chat: it?.chat ? print("chat", source, it.chat, it.thread ?? "") : print("root", root), piece: print("root", root),
          who: script ? "*cli" : mine ? "" : uid || `${app !== "" && it?.type !== "dm" ? "*" : "?"}${app}`, shared, private: it?.type === "dm", start: real(it?.t) ? it.t : 0, again: it?.before === "compression" };
        if (places.size >= PLACES) places.clear();
        places.set(sid, p);
        return p;
      };
      // the piece of work each chat is on now: from what was asked to the last thing done for it, with no long silence in
      // it. It's kept with the place in the rows, so one that spans two counts is still one piece.
      const going = new Map((own.prepare("select chat, who, since, last, steps, live from going where agent = ?").all(a.id) as (Omit<Going, "live"> & { chat: number; live: number })[]).map(({ chat, ...g }) => [chat, { ...g, live: !!g.live }] as [number, Going]));
      const leave = own.prepare("delete from going where agent = ?"), keep = own.prepare("insert into going (agent, chat, who, since, last, steps, live) values (?, ?, ?, ?, ?, ?, ?)");
      const soFar = (g: Going) => {
        if (g.last <= g.since) return;
        const d = at(g.since);
        most.run(d.year, a.id, "work:minutes", `${g.who}|${d.day}`, Math.floor((g.last - g.since) / 60));
        if (g.steps) most.run(d.year, a.id, "work:steps", `${g.who}|${d.day}`, g.steps);
      };
      const met = new Set<string>();
      const meet = (k: string, app: string, mine: number) => { if (!met.has(k + mine)) { met.add(k + mine); person.run(k, app, mine); } };

      const stamp = (r: Row) => `${r.sid}|${Math.round(r.t * 10)}`;
      const one = (r: Row, bunch: boolean) => {
        if (!real(r.t)) return;
        const p = place(r.sid), talk = TALK_SOURCES.has(p.source), asked = TALK_SOURCES.has(p.from), g = asked ? going.get(p.piece) : undefined;
        if (p.source === "cron" && !p.again && fresh(print("s", a.id, r.sid))) { const d = at(p.start || r.t); more.run(d.year, a.id, "job:day", d.day, 1); }
        // it had stopped, and a timer or a notice woke it: no longer the same stretch. (Making room in a long chat isn't that)
        const woken = () => { if (g?.live && r.t - g.last > WOKEN_S) { soFar(g); g.live = false; } };
        if (g?.live && r.role !== "user") { if (r.t - g.last > SILENCE_S) { soFar(g); g.live = false; } else if (r.t > g.last) g.last = r.t; }
        if (r.role === "tool") {
          // (a call's own id says it all; an older Hermes kept none, or a short one it used again)
          if (!fresh(r.call && r.call.length >= 14 ? print("t", a.id, r.call) : print("t", a.id, r.call ?? "", r.tool ?? "", r.t))) return;
          const d = at(r.t);
          more.run(d.year, a.id, "step:kind", kindOf(r.tool ?? ""), 1); // (what kind of thing it was: a tool of somebody's own can be called anything)
          more.run(d.year, a.id, "step:day", d.day, 1);
          if (asked) more.run(d.year, a.id, "step:asked", `${g?.who ?? place(p.root).who}|`, 1); // (for whoever asked, not a schedule)
          if (g?.live) g.steps++;
          return;
        }
        if (talk && r.woke && r.role === "user") woken();
        if (!talk || r.hidden || (r.role !== "user" && r.role !== "assistant") || r.calls) return;
        const raw = storedContent(r.content) ?? "";
        if (r.role === "assistant") {
          if (!raw.trim() || !fresh(print("a", a.id, p.chat, raw, raw.length > 40 ? "" : Math.round(r.t)))) return;
          more.run(at(r.t).year, a.id, "reply:words", "", words(raw));
          return;
        }
        const said = typed(raw, p.shared);
        if (!said) { if (!madeRoom(raw)) woken(); return; }
        // (Hermes puts a name on everything where several people write to one chat. One without, among those with: nobody's)
        const several = print("several", a.id, p.root), who = said.who ? tag("n", p.app, said.who.toLowerCase()) : p.shared && said.by ? tag("u", p.app, said.by) : p.shared && known.get(several) ? `*${p.app}` : p.who;
        if (said.who) first.run(several);
        const k = print("u", a.id, p.chat, who, said.text), number = r.sent ? print("m", a.id, p.chat, r.sent) : null;
        if (number !== null && !fresh(number)) return; // the chat app's own number for it: that one's in already
        if (before.get({ k, m: number, t: r.t, near: bunch || said.text.length > 40 ? DAY_S : 30 })) return;
        tell.run(k, r.t, number);
        if (who) meet(who, p.app, said.who ? called(said.who, job.owner) : p.private ? 1 : 0);
        // whoever writes first in a chat is the account it was opened by: that's how a name and an account go together
        if (p.uid && p.root === r.sid && fresh(print("first", a.id, r.sid)) && said.who) { meet(p.uid, p.app, 0); link.run(who, p.uid); }
        if (g?.live) soFar(g);
        going.set(p.piece, { who, since: r.t, last: r.t, steps: 0, live: true });
        const d = at(r.t);
        more.run(d.year, a.id, "ask:day", `${who}|${d.day}`, 1);
        more.run(d.year, a.id, "ask:hour", `${who}|${String(d.hour).padStart(2, "0")}`, 1);
        if (d.hour < 5) most.run(d.year, a.id, "ask:late", `${who}|${d.day}`, d.minute);
        // how long it was, for one that looks typed (a wall of text or a piece of code was pasted)
        const n = said.text.length > 8000 || said.text.includes("```") ? 0 : words(said.text);
        if (n) { more.run(d.year, a.id, "ask:length", `${who}|${String(Math.min(n, 99)).padStart(2, "0")}`, 1); most.run(d.year, a.id, "ask:longest", `${who}|`, n); }
        const note = (kind: string, found: string[]) => { for (const x of found) more.run(d.year, a.id, kind, `${who}|${x}`, 1); };
        note("say", sayings(said.text)); note("laugh", laughs(said.text)); note("habit", habits(said.text));
      };

      unmark.run(a.id, a.from);
      if (!a.from) going.clear();
      let edge = "";
      for (let id = a.from; id < a.top;) {
        const began = Date.now(), lot = rows.all(id, a.top) as Row[];
        if (!lot.length) break;
        const end = lot.at(-1)!;
        own.exec("begin");
        try {
          let newest = 0;
          const together = new Map([[edge, 1]]), asks = lot.filter((r) => r.role === "user");
          for (const r of [...asks, ...(lot.length === LOT ? (next.all(end.id, a.top) as Row[]).filter((r) => r.role === "user") : [])]) together.set(stamp(r), (together.get(stamp(r)) ?? 0) + 1); // (a bunch may go on in the next lot)
          if (asks.length) edge = stamp(asks.at(-1)!);
          for (const r of lot) { one(r, r.role === "user" && together.get(stamp(r))! > 1); if (real(r.t) && r.t > newest) newest = r.t; }
          leave.run(a.id);
          for (const [chat, g] of going) {
            if (g.live) { soFar(g); if (newest - g.last > SILENCE_S) g.live = false; }
            if (newest - g.last > DAY_S) going.delete(chat); else keep.run(a.id, chat, g.who, g.since, g.last, g.steps, g.live ? 1 : 0);
          }
          mark.run(a.id, end.id, rowNow(end.id) ?? 0); oldMarks.run({ a: a.id });
          own.exec("commit");
        } catch (e) { own.exec("rollback"); throw e; }
        read += lot.length; id = end.id;
        say({ at: Math.min(read, of), of });
        await rest(Math.min(REST_MOST, Date.now() - began)); // (as long as it took: the agents and the OS go first)
      }
    } catch { missed.push(a.id); } finally { db?.close(); } // (busy: what's counted is kept, the rest comes next time)
  }
  settle(own);
  if (!missed.length) mark.run("*", 0, 0); // (everything has been counted at least once: server/recap.ts)
  own.close();
  say({ done: true, read, missed });
}

if (parentPort && workerData?.counts) {
  const port = parentPort;
  let last = 0;
  void count(workerData as Job, (s) => { if ("done" in s || Date.now() - last > 400 || s.at === 0) { last = Date.now(); port.postMessage(s); } });
}
