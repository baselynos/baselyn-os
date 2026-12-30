// The phone's chat list on an agent with thousands of scheduled runs (the owner's OS, 2026-12-05 2:35 PM: it answered nothing
// for five minutes, one core flat out). A read or unread mark made on the web is told to the phones, which rebuilds the
// phone's whole list (server/app-line/talks.ts `all()`); for every talk the agent's chats didn't cover, which is every
// scheduled run, it opened the agent's database again. Mira has about 16,000 scheduled runs. Now each agent's database
// is read once for the whole list. Against the real server with a paired test phone and a made-up Hermes home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { client, configure } from "./helpers.ts";
import { phone } from "./phone-pages/demo.ts";
import { fakeHermes, now } from "./fake-hermes-state.ts";

const RUNS = 8000;   // scheduled runs on file (Mira: about 16,000)
const QUIET_MS = 2500; // the longest the server may leave a small request waiting (before the fix: 4.6 s here, five minutes on the owner's OS)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("an agent with thousands of scheduled runs: a mark from the web reaches the phone, the phone's list opens, and the server keeps answering", { timeout: 240_000 }, async () => {
  let fake: ReturnType<typeof fakeHermes> | undefined;
  const os = await phone({
    async seed(b) {
      const home = join(b.dir, "hermes");
      fake = fakeHermes(home);
      fake.session("walk", "discord"); fake.say("walk", "user", "site walk notes?", now() - 600); fake.say("walk", "assistant", "Here they are.", now() - 590);
      const db = new DatabaseSync(join(home, "state.db"));
      const add = db.prepare("insert into sessions (id, source, started_at, last_activity_at, message_count) values (?, 'cron', ?, ?, 1)");
      const put = db.prepare("insert into messages (session_id, role, content, timestamp) values (?, 'assistant', 'Nightly check: nothing to report.', ?)");
      db.exec("begin");
      for (let i = 0; i < RUNS; i++) { const at = now() - 7200 - i * 400; add.run(`run-${i}`, at, at); put.run(`run-${i}`, at); }
      db.exec("commit"); db.close();
      const url = await fake.listen();
      configure(b, (cfg) => { cfg.hermes = { api: url, profiles: [{ id: "default", name: "Juno" }] }; });
    },
    env: (b) => ({ BWOS_HERMES_HOME: join(b.dir, "hermes"), HERMES_KEY_DEFAULT: "hermes-default-" + "d".repeat(24) }),
  }).catch((error) => { fake?.close(); throw error; });
  try {
    const web = client(os.box);
    // a small request every 100 ms, the whole time: how long the server left one waiting
    let worst = 0, going = true;
    const watch = (async () => { while (going) { const a = Date.now(); await web.get("/os/api/health"); worst = Math.max(worst, Date.now() - a); await sleep(100); } })();
    try {
      const told = os.event((ev) => ev.e === "talk.changed" && ev.p.talk.id === "h:default:walk" && ev.p.talk.unread === 1);
      assert.equal((await web.post("/os/api/comms/default/sessions/walk/mark", { read: false })).status, 200);
      await told;
      const list = await os.call("talks.list", {});
      assert.ok(list.ok, JSON.stringify(list).slice(0, 300));
      const talks = (list as any).r.talks as { id: string; unread: number }[];
      assert.equal(talks.find((t) => t.id === "h:default:walk")?.unread, 1, "the chat marked unread on the web is unread on the phone");
      const run = talks.find((t) => t.id.startsWith("h:default:run-"));
      assert.ok(run, "scheduled runs are still on the phone's list");
      assert.equal(run.unread, 0, "a scheduled run is never unread");
      const opened = await os.call("talks.open", { talk: "h:default:walk" });
      assert.ok(opened.ok, JSON.stringify(opened).slice(0, 300));
      await sleep(300);
    } finally { going = false; await watch; }
    assert.ok(worst < QUIET_MS, `the server left a small request waiting ${worst} ms while it rebuilt the phone's list`);
  } finally { await os.stop(); fake?.close(); }
});
