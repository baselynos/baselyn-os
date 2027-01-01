// A made-up year with a crew for the year recap's tests (server/recap.ts): agents' databases shaped like Hermes' own,
// with everything the count has to see through in them (copies, wrapped messages, runs nobody asked for). The year is a
// fixed one, 2025, so nothing here depends on the day the tests run. Every word and number is invented.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const YEAR = 2025;
/** A moment that summer on a Los Angeles clock, in Hermes' seconds. */
export const when = (day: string, time = "10:00:00") => Date.parse(`${day}T${time.length === 5 ? time + ":00" : time}-07:00`) / 1000;
export const plus = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** One agent's state.db. */
export function agentDb(file: string) {
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`pragma journal_mode = wal;
    create table if not exists sessions (id text primary key, source text not null, title text, started_at real not null, last_activity_at real, message_count integer default 0,
      parent_session_id text, end_reason text, ended_at real, user_id text, chat_type text, chat_id text, thread_id text, session_key text);
    create table if not exists messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text, active integer not null default 1, compacted integer not null default 0, display_kind text, platform_message_id text);`);
  const put = db.prepare("insert into messages (session_id, role, content, tool_calls, tool_call_id, tool_name, timestamp, display_kind, platform_message_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  let calls = 0;
  const kit = {
    db,
    chat: (id: string, at: number, source = "api_server", parent: string | null = null, o: { user?: string; type?: string; room?: string; key?: string } = {}) => {
      db.prepare("insert into sessions (id, source, started_at, last_activity_at, parent_session_id, user_id, chat_type, chat_id, session_key) values (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, source, at, at, parent, o.user ?? null, o.type ?? null, o.room ?? null, o.key ?? null);
      return id;
    },
    /** Hermes makes room: `from` is over, and `id` carries it on. */
    goesOn: (from: string, id: string, at: number) => {
      const s = db.prepare("select source, user_id, chat_type, chat_id from sessions where id = ?").get(from) as { source: string; user_id: string; chat_type: string; chat_id: string };
      kit.chat(id, at, s.source, from, { user: s.user_id, type: s.chat_type, room: s.chat_id });
      db.prepare("update sessions set end_reason = 'compression' where id = ?").run(from);
    },
    ask: (sid: string, at: number, text: string, kind: string | null = null, number: string | null = null) => { put.run(sid, "user", text, null, null, null, at, kind, number); },
    reply: (sid: string, at: number, text: string) => { put.run(sid, "assistant", text, null, null, null, at, null, null); },
    /** One step: the agent's call and what came back. `id` is the call's own; the same one again is a copy. */
    step: (sid: string, at: number, tool: string, id = `call_${String(++calls).padStart(12, "0")}`) => {
      put.run(sid, "assistant", "", JSON.stringify([{ id, type: "function", function: { name: tool, arguments: "{}" } }]), null, null, at, null, null);
      put.run(sid, "tool", "done", null, id, tool, at, null, null);
      return id;
    },
    close: () => db.close(),
  };
  return kit;
}

export const FROM = "2025-06-02", DAYS = 70;
/** How many messages the owner sent on each of those days: a four-day gap, then a loud day, then every day to the end. */
export const perDay = (i: number) => (i >= 20 && i < 24 ? 0 : i === 45 ? 24 : 1 + ((i * 7) % 4));
const SAID = ["Where did we leave the lantern order?", "please check the print shop's hours", "ok", "lol that's a good one", "Can you make the flyer shorter and move the date to the top?", "thanks, that works", "What's left for the open house on Saturday, and who is bringing the coffee?"];
const TOOLS = ["read_file", "terminal", "web_search", "write_file", "terminal", "browser_open"];

/** A summer with a crew (three agents) or with one. */
export function madeUpYear(home: string, crew: boolean) {
  const files = crew ? [home, join(home, "profiles", "tomas"), join(home, "profiles", "priya")] : [home];
  const agents = files.map((dir) => agentDb(join(dir, "state.db")));
  let n = 0;
  for (let i = 0; i < DAYS; i++) {
    const day = plus(FROM, i);
    for (let k = 0; k < perDay(i); k++, n++) {
      const a = agents[crew && n % 10 >= 7 ? (n % 10 === 9 ? 2 : 1) : 0], late = n % 23 === 5;
      const at = when(day, `${late ? "00" : String(8 + ((n * 5) % 11)).padStart(2, "0")}:${String((k * 2) % 60).padStart(2, "0")}`), sid = a.chat(`c${n}`, at);
      const big = n === 98; // (one long note, and the long job it set off)
      a.ask(sid, at, big ? `Here's the whole plan for the open house. ${"Move one more table to the back wall. ".repeat(20)}` : `${SAID[n % SAID.length]}${n % 7 === 2 ? "" : ` (${n})`}`);
      for (let s = 0; s <= (big ? 14 : n % 6); s++) a.step(sid, at + (big ? 240 : 60) * (s + 1), TOOLS[(n + s) % TOOLS.length]);
      a.reply(sid, at + 60 * (big ? 62 : 8), "It's done, and the note is in the folder.");
    }
    const at = when(day, "05:00"), sid = agents[0].chat(`job${i}`, at, "cron");
    agents[0].ask(sid, at, "Run the morning check."); agents[0].step(sid, at + 30, "terminal"); agents[0].reply(sid, at + 60, "All clear.");
  }
  for (const a of agents) a.close();
}
/** What the usage ledger kept for that summer (server/usage-ledger.ts), in its own files. */
export function madeUpLedger(data: string, names: Record<string, number>) {
  const dir = join(data, "usage-ledger");
  mkdirSync(dir, { recursive: true });
  const cols = "day,machine,tool,agent,model,billed_via,input,cache_read,cache_write,output,total_tokens,api_usd_low,api_usd_high,priced_by,updated_at";
  writeFileSync(join(dir, "2025-06_ai-usage__bwos.csv"), [cols, ...Object.entries(names).map(([agent, tokens]) => `2025-06-10,this-machine,Hermes,${agent},sample-large,plan,${tokens},0,0,0,${tokens},${tokens / 10_000},${tokens / 10_000},table,2025-06-11T00:00:00.000Z`)].join("\n") + "\n");
  writeFileSync(join(dir, "plan-history__bwos.csv"), "month,plan,amount_usd,source,updated_at\n2025-06,Assistant Pro,200,owner,2025-06-11T00:00:00.000Z\n2025-07,Assistant Pro,200,owner,2025-07-11T00:00:00.000Z\n");
}
