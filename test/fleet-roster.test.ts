// The roster straight from Hermes (server/fleet-roster.ts), by the old heartbeat daemon's rules: an open session active in
// the last 150 s is working (waiting when it reads like an approval wait), a recently ended one is "last completed",
// a BLOCKED Council tasking makes it blocked, the API not answering makes it offline — and titles/fragments are scrubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dir = mkdtempSync(join(tmpdir(), "bwos-roster-"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ host: "127.0.0.1", port: 4198, library: { root: join(dir, "lib") } }));
process.env.BWOS_CONFIG = join(dir, "config.json");
process.env.BWOS_DATA = join(dir, "data");
const fr = await import("../server/fleet-roster.ts");

const now = 1_800_000_000;
function db(rows: Record<string, unknown>[]) {
  const p = join(dir, `s${Math.random().toString(36).slice(2)}.db`), d = new DatabaseSync(p);
  d.exec("create table sessions (source text, title text, title_source text, last_activity_at real, last_activity_description text, ended_at real, started_at real, archived int default 0, hidden int default 0)");
  for (const r of rows) d.prepare("insert into sessions (source, title, title_source, last_activity_at, last_activity_description, ended_at, started_at) values (?,?,?,?,?,?,?)")
    .run((r.source as string) ?? "discord", (r.title as string) ?? null, (r.title_source as string) ?? null, (r.last as number) ?? null, (r.desc as string) ?? null, (r.ended as number) ?? null, (r.started as number) ?? now - 3600);
  d.close();
  return p;
}

test("an open session active in the last 150 s is working, and the current task says what it is", () => {
  const a = fr.activity(db([{ title: "OP-02 run-of-show", title_source: "llm", last: now - 30, desc: "Drafting the cold open" }]), now);
  assert.equal(a.activeTotal, 1);
  assert.equal(fr.status(true, a, []), "working");
  assert.equal(fr.currentTask("working", a, []), "OP-02 run-of-show — Drafting the cold open");
});

test("a session that ended on the agent's answer isn't work, however fresh; another one still going is", () => {
  const p = db([{ title: "Hello", last: now - 5 }]);
  assert.equal(fr.status(true, fr.activity(p, now), []), "working", "nothing said it's answered");
  const a = fr.activity(p, now, new Set(["1"]));
  assert.equal(a.activeTotal, 0);
  assert.equal(fr.status(true, a, []), "available");
  assert.equal(a.lastActivityAt, now - 5, "still when it was last heard from");
  assert.equal(fr.activity(db([{ last: now - 5 }, { last: now - 9 }]), now, new Set(["1"])).activeTotal, 1);
});

test("waiting on an approval reads as waiting; an older open session doesn't count as active", () => {
  const a = fr.activity(db([{ last: now - 20, desc: "awaiting user approval to restart the gateway" }, { last: now - 900, desc: "old" }]), now);
  assert.equal(a.activeTotal, 1);
  assert.equal(fr.status(true, a, []), "waiting");
});

test("nothing active: blocked when a Council tasking is BLOCKED for it, else available; offline when the API is down", () => {
  const a = fr.activity(db([{ source: "cron", title: "Daily digest", last: now - 4000, ended: now - 4000 }]), now);
  assert.equal(a.activeTotal, 0);
  assert.deepEqual(a.lastCompleted, { title: "Daily digest", at: now - 4000 }, "a cron job's name is public");
  assert.equal(fr.status(true, a, ["TASK-1"]), "blocked");
  assert.equal(fr.currentTask("blocked", a, ["TASK-1", "TASK-2", "TASK-3"]), "Blocked on TASK-1, TASK-2");
  assert.equal(fr.status(true, a, []), "available");
  assert.equal(fr.status(false, a, []), "offline");
});

test("only summarized titles leave; keys, tokens and paths are scrubbed", () => {
  assert.equal(fr.publicTitle("Bruce asked me to email Kira about the lease", null, "discord"), "Discord session");
  assert.equal(fr.publicTitle("x", "derived", "api_server"), "OS chat");
  assert.equal(fr.scrub("token sk-abcdef123456789 at /home/owner/.hermes/state.db"), "token [redacted] at [path]");
  assert.equal(fr.activity(join(dir, "missing.db"), now).error, "state.db missing");
});
