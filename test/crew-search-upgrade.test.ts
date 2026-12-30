// Crew → Search on an OS whose index was built before Hermes' picture messages were read whole on Node 22 (f051fd89).
// The old reader read each such message as "" and stored nothing for it, but still counted the row and moved the
// session's high-water mark past it, so a later pass took the session as indexed. The index version changed with the
// fix, so an index in that state is rebuilt once and the caption is found.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { client, sandbox, start, stop, configure } from "./helpers.ts";

test("an index that skipped a picture message's words finds them after the upgrade", async () => {
  const box = await sandbox(), home = join(box.dir, "hermes");
  configure(box, (cfg) => { cfg.hermes = { api: "", profiles: [{ id: "default", name: "Mira" }] }; });
  mkdirSync(home, { recursive: true });
  const hermes = new DatabaseSync(join(home, "state.db"));
  hermes.exec(`create table state_meta (key text primary key, value text);
    create table sessions (id text primary key, source text not null, title text, started_at real not null, last_activity_at real, message_count integer default 0);
    create table messages (id integer primary key autoincrement, session_id text not null, role text not null, content text, timestamp real not null);
    insert into state_meta values ('db_file_generation', 'gen-1');
    insert into sessions values ('api_1', 'api_server', 'Deck', 1790000000, 1790000002, 3);`);
  const say = hermes.prepare("insert into messages (session_id, role, content, timestamp) values ('api_1', ?, ?, ?)");
  say.run("user", "Start the deck list", 1790000000);
  // a picture message exactly as Hermes stores it: its sentinel, then the parts' JSON
  const picture = Number(say.run("user", "\u0000json:" + JSON.stringify([{ type: "text", text: "Is this lattice too thin" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]), 1790000001).lastInsertRowid);
  say.run("assistant", "It is fine for a deck rail.", 1790000002);
  hermes.close();
  const env = { BWOS_HERMES_HOME: home }, api = client(box);
  const found = async (q: string) => (await api.get(`/os/api/crew/search?q=${encodeURIComponent(q)}`)).data.total.sessions as number;

  let srv = await start(box, env);
  try { assert.equal((await api.post("/os/api/crew/search/reindex")).status, 200); assert.equal(await found("lattice"), 1); }
  finally { await stop(srv); }

  // the index as the old reader left it: the session done up to its last row, the picture message's words not in it
  const index = new DatabaseSync(join(box.dir, "data", "crew-search.sqlite"));
  const part = index.prepare("select hi, n from parts where key = 'h:default:api_1'").get() as { hi: number; n: number };
  assert.deepEqual({ ...part }, { hi: picture + 1, n: 3 });
  assert.equal(Number(index.prepare("delete from docs where part = 'h:default:api_1' and mid = ?").run(String(picture)).changes), 1);
  index.prepare("update meta set v = '4' where k = 'version'").run(); // the version before the fix
  index.close();

  srv = await start(box, env);
  try {
    assert.equal((await api.post("/os/api/crew/search/reindex")).status, 200);
    assert.equal(await found("deck list"), 1, "the rest is there");
    assert.equal(await found("lattice"), 1, "the picture message's words are found");
  } finally { await stop(srv); }
});
