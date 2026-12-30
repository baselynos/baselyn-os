// The Library's capture of a photo the owner sent an agent (server/library.ts `capture`, `lookup`): its caption (what
// the agent saw) and the owner's words come from the agent's Hermes session log. Hermes stores a message sent with a
// picture as "\0json:" + its parts' JSON, and SQLite's LIKE stops at that NUL (Node 22 also reads such a TEXT value
// as ""), so until 2026-12-05 such a photo was filed with no caption, no note and a made-up name. A link in the cache is
// never taken (only Hermes' own files are).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { configure, sandbox, useSandbox } from "./helpers.ts";

test("a photo sent with words, stored as Hermes' serialized parts, is filed with its caption and the owner's words", async () => {
  const box = await sandbox(), home = join(box.dir, "hermes"), cache = join(home, "cache", "images");
  mkdirSync(cache, { recursive: true });
  configure(box, (cfg) => { cfg.library.sources = [{ id: "mira-cache", name: "Mira's pictures", path: cache, agent: "mira", capture: true }]; });
  useSandbox(box);
  const at = 1_790_000_000, name = "img_0a1b2c3d4e5f.png", abs = join(cache, name);
  writeFileSync(abs, Buffer.from("89504e470d0a1a0a", "hex"));
  utimesSync(abs, at, at);
  // a link in the cache, to a picture somewhere else: never followed, never taken
  mkdirSync(join(box.dir, "elsewhere"), { recursive: true });
  writeFileSync(join(box.dir, "elsewhere", "private.png"), Buffer.from("89504e470d0a1a0aff", "hex"));
  symlinkSync(join(box.dir, "elsewhere", "private.png"), join(cache, "img_ffeeddccbbaa.png"));
  const log = new DatabaseSync(join(home, "state.db"));
  log.exec(`create table sessions (id text primary key, source text);
    create table messages (id integer primary key autoincrement, session_id text, role text, content text, timestamp real);
    insert into sessions values ('disc_1', 'discord');`);
  const words = `[The user sent an image~ Here's what I can see:\nA cracked fence post by the side gate\n]\n[If you need a closer look, use vision_analyze with image_url: ${abs} ~]\n[Bruce] can we patch this or replace it`;
  const say = log.prepare("insert into messages (session_id, role, content, timestamp) values ('disc_1', ?, ?, ?)");
  say.run("user", "[Bruce] morning", at - 60);
  say.run("user", "\u0000json:" + JSON.stringify([{ type: "text", text: words }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }]), at);
  say.run("assistant", "Patch it.", at + 5);
  log.close();

  const library = await import("../server/library.ts");
  library.capture(); // (its sweep may have run on import already: either way, once)
  const dir = join(box.library, "Inbox", "Mira", "From Bruce"), filed = readdirSync(dir).find((f) => f.endsWith(".png"))!;
  assert.match(filed, /_a-cracked-fence-post-by-the-side-gate__bruce\.png$/, "named from what the agent saw");
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".png")).length, 1, "the link in the cache isn't taken");
  assert.equal(JSON.parse(readFileSync(join(box.dir, "data", "library-captured.json"), "utf8"))["mira-cache/img_ffeeddccbbaa.png"], undefined);
  const meta = JSON.parse(readFileSync(join(dir, filed + ".json"), "utf8"));
  assert.deepEqual([meta.caption, meta.note, meta.via], ["A cracked fence post by the side gate", "can we patch this or replace it", "discord"]);
});
