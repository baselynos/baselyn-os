// A Hermes home shaped like the real one for the Crew list's marks (server/chat-marks.ts): one profile's state.db (the
// OS opens it read-only) and its API server: sessions, messages, and a reply stream the test drives. Used by
// test/chat-marks.test.ts and test/crew-chats-browser.test.ts.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const now = () => Date.now() / 1000;
export const call = (id: string) => JSON.stringify([{ id, type: "function", function: { name: "terminal", arguments: "{}" } }]);

/** A Hermes home with one profile's state.db, and its API server: sessions, messages, and a reply stream the test drives. */
export function fakeHermes(dir: string) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec(`
    pragma journal_mode = wal;
    create table sessions (id text primary key, source text not null, title text, started_at real not null, last_activity_at real, message_count integer default 0,
      parent_session_id text, end_reason text, ended_at real);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, tool_calls text,
      tool_call_id text, tool_name text, timestamp real not null, codex_message_items text, active integer not null default 1, compacted integer not null default 0);
  `);
  const session = (id: string, source = "api_server", title: string | null = null) =>
    db.prepare("insert into sessions (id, source, title, started_at, last_activity_at) values (?, ?, ?, ?, ?)").run(id, source, title, now() - 7200, now() - 7200);
  const say = (sid: string, role: string, content: string, at = now(), calls?: string) => {
    db.prepare("insert into messages (session_id, role, content, tool_calls, timestamp) values (?, ?, ?, ?, ?)").run(sid, role, content, calls ?? null, at);
    db.prepare("update sessions set message_count = message_count + 1, last_activity_at = ? where id = ?").run(at, sid);
  };
  /** Hermes compressed `parent` and carried on in `id` (crew-search.ts's chain rule: one chat). */
  const continued = (id: string, parent: string, source = "api_server") => {
    db.prepare("update sessions set end_reason = 'compression', ended_at = ? where id = ?").run(now() - 60, parent);
    db.prepare("insert into sessions (id, source, started_at, last_activity_at, parent_session_id) values (?, ?, ?, ?, ?)").run(id, source, now() - 30, now() - 30, parent);
  };
  /** The newest message id. */
  const top = () => (db.prepare("select max(id) as n from messages").get() as { n: number | null }).n ?? 0;
  const streams = new Set<ServerResponse>();
  /** Answers one request (`url` without any /p/<profile> prefix), so a test can put two profiles behind one address. */
  const handle = (req: IncomingMessage, res: ServerResponse, url = req.url ?? "") => {
    if (req.method === "POST" && /\/chat\/stream$/.test(url)) {
      req.resume();
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`event: run.started\ndata: ${JSON.stringify({ run_id: "run-1" })}\n\n`);
      streams.add(res);
      res.on("close", () => streams.delete(res));
      return;
    }
    const named = req.method === "PATCH" ? /\/api\/sessions\/([^/?]+)$/.exec(url) : null;
    if (named) { // a rename: Hermes keeps titles unique in a profile
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const sid = decodeURIComponent(named[1]), title = String(JSON.parse(raw || "{}").title ?? "");
        const taken = db.prepare("select 1 from sessions where title = ? and id != ?").get(title, sid);
        if (taken) { res.writeHead(409, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: { message: `Title '${title}' is already in use by session x` } })); }
        db.prepare("update sessions set title = ? where id = ?").run(title, sid);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: sid, title }));
      });
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const m = /\/api\/sessions\/([^/?]+)\/messages/.exec(url);
    if (m) return res.end(JSON.stringify({ data: db.prepare("select * from messages where session_id = ? order by id").all(decodeURIComponent(m[1])) }));
    if (req.method === "POST" && /\/api\/sessions$/.test(url)) { session("made-here"); return res.end(JSON.stringify({ id: "made-here" })); }
    if (url.startsWith("/api/sessions")) return res.end(JSON.stringify({ data: db.prepare("select * from sessions order by last_activity_at desc").all() }));
    res.end("{}");
  };
  const server: Server = createServer((req, res) => handle(req, res));
  /** Hermes sends this event on every open reply stream (and `end` closes them). */
  const send = (event: string, data: object = {}, end = false) => { for (const s of streams) { s.write(`event: ${event}\ndata: ${JSON.stringify({ run_id: "run-1", ...data })}\n\n`); if (end) s.end(); } };
  const listen = () => new Promise<string>((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(server.address() as any).port}`)));
  const close = () => { for (const s of streams) s.destroy(); server.closeAllConnections?.(); server.close(); db.close(); };
  return { db, session, say, continued, top, send, streams, handle, listen, close };
}

