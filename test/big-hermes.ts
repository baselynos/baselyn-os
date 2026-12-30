// A made-up Hermes home the size of a busy one, for the speed tests: Hermes' own tables, columns and indexes (as its
// schema has them), thousands of sessions and as many messages as asked for. Nothing in it is anybody's.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
create table sessions (id text primary key, source text not null, user_id text, session_key text, chat_id text, display_name text, model text, model_config text,
  system_prompt text, parent_session_id text, started_at real not null, ended_at real, end_reason text, message_count integer default 0, input_tokens integer default 0,
  cwd text, title text, title_source text, last_activity_at real, last_activity_description text, rewind_count integer not null default 0, archived integer not null default 0,
  hidden integer not null default 0, tool_names text);
create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_call_id text, tool_calls text, tool_name text,
  timestamp real not null, codex_message_items text, _compressed_summary integer not null default 0, active integer not null default 1, compacted integer not null default 0, display_kind text);
create table state_meta (key text primary key, value text);
`;
const INDEXES = `
create index idx_sessions_source on sessions(source);
create index idx_sessions_source_id on sessions(source, id);
create index idx_sessions_parent on sessions(parent_session_id);
create index idx_sessions_started on sessions(started_at desc);
create index idx_sessions_effective_activity on sessions(coalesce(last_activity_at, started_at) desc, started_at desc);
create index idx_messages_session on messages(session_id, timestamp);
create index idx_messages_session_id on messages(session_id, id);
create index idx_messages_assistant_calls_by_session on messages(session_id) where role = 'assistant' and tool_calls is not null;
`;
const WORDS = "the plan holds and the next step is small so we check it twice before it goes out to anybody ".split(" ");
const words = (n: number, seed: number) => { let s = ""; for (let i = 0; s.length < n; i++) s += WORDS[(seed + i * 7) % WORDS.length] + " "; return s.slice(0, n); };

/** `sessions` chats with `messages` rows between them, oldest first, the newest a minute ago. */
export function bigHermes(file: string, o: { sessions: number; messages: number; prompt?: number; days?: number }) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file), now = Date.now() / 1000, from = now - (o.days ?? 90) * 86400, each = Math.max(2, Math.round(o.messages / o.sessions));
  db.exec("pragma journal_mode = wal; pragma synchronous = off;" + SCHEMA);
  const s = db.prepare(`insert into sessions (id, source, model, model_config, system_prompt, parent_session_id, started_at, ended_at, end_reason, message_count, title, title_source, last_activity_at, tool_names)
    values (?, ?, 'model', ?, ?, ?, ?, ?, ?, ?, ?, 'auto', ?, ?)`);
  const m = db.prepare("insert into messages (session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp) values (?, ?, ?, ?, ?, ?, ?)");
  const prompt = words(o.prompt ?? 16_000, 3), tools = JSON.stringify(Array.from({ length: 60 }, (_, i) => `tool_number_${i}`));
  const SOURCES = ["cron", "cron", "cron", "discord", "api_server", "subagent"];
  db.exec("begin");
  for (let i = 0; i < o.sessions; i++) {
    const id = `s${String(i).padStart(6, "0")}`, source = SOURCES[i % 6], at = from + ((now - 60 - from) * i) / o.sessions;
    const goesOn = i % 48 === 4, parent = i % 48 === 10 ? `s${String(i - 6).padStart(6, "0")}` : null; // one in eight chats was compressed once
    s.run(id, source, words(900, i), prompt, parent, at, goesOn || source === "cron" ? at + 30 : null, goesOn ? "compression" : source === "cron" ? "cron_complete" : null, each, `Chat ${i}`, at + 30, tools);
    for (let k = 0; k < each; k++) {
      const kind = k === 0 ? 0 : k === each - 1 ? 3 : k % 2 ? 1 : 2, t = at + (k * 30) / each;
      if (kind === 0) m.run(id, "user", words(300, i + k), null, null, null, t);
      else if (kind === 1) m.run(id, "assistant", "", null, JSON.stringify([{ id: `c${k}`, type: "function", function: { name: "terminal", arguments: JSON.stringify({ command: words(120, k) }) } }]), null, t);
      else if (kind === 2) m.run(id, "tool", words(3000, i + k), `c${k - 1}`, null, "terminal", t);
      else m.run(id, "assistant", words(900, i + k), null, null, null, t);
    }
  }
  db.exec("commit;" + INDEXES + "pragma wal_checkpoint(truncate);");
  let n = 0;
  return {
    db,
    /** A scheduled run comes and goes, as it does all day long: a session, its question and its answer. */
    scheduled() {
      const id = `late${n++}`, at = Date.now() / 1000;
      s.run(id, "cron", words(900, n), prompt, null, at, at, "cron_complete", 2, `Run ${n}`, at, tools);
      m.run(id, "user", "Go", null, null, null, at); m.run(id, "assistant", "Done.", null, null, null, at);
    },
    /** The owner says something, or the agent answers, in a chat that's there. */
    say(id: string, role: "user" | "assistant", content: string) { m.run(id, role, content, null, null, null, Date.now() / 1000); db.prepare("update sessions set last_activity_at = ? where id = ?").run(Date.now() / 1000, id); },
    close() { db.close(); },
  };
}
