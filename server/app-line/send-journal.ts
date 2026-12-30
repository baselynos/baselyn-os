import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stateDb } from "../comms.ts";
import { STORED_CONTENT_SQL, storedContent, storedWords } from "../chat-blocks.ts";
import type { Message } from "./protocol/messages.ts";

export const sendHash = (s: string) => createHash("sha256").update(s).digest("hex");
type Receipt = { key: string; hash: string; message: string; state: "pending" | "dispatched"; base_mid: number; wire_hash: string | null;
  quote: string | null; device: string; attachments: string | null; retry_state: "attempted" | "refused" | null; forwarded: number; mid: number | null };

export function sendJournal(dir: string) {
  let journal: DatabaseSync | null = null;
  function db() {
    if (journal) return journal;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "sends.sqlite");
    if (!existsSync(path)) writeFileSync(path, "", { mode: 0o600 });
    const opened = new DatabaseSync(path);
    opened.exec(`create table if not exists sends (device text, key text, hash text, message text, state text default 'dispatched',
      base_mid integer default 0, wire_hash text, talk text, quote text, attachments text, retry_state text, primary key(device, key))`);
    const columns = opened.prepare("pragma table_info(sends)").all().map((r) => r.name);
    if (!columns.includes("state")) opened.exec("alter table sends add column state text default 'dispatched'");
    if (!columns.includes("base_mid")) opened.exec("alter table sends add column base_mid integer default 0");
    if (!columns.includes("wire_hash")) opened.exec("alter table sends add column wire_hash text");
    if (!columns.includes("talk")) opened.exec("alter table sends add column talk text");
    if (!columns.includes("quote")) opened.exec("alter table sends add column quote text");
    if (!columns.includes("attachments")) opened.exec("alter table sends add column attachments text");
    if (!columns.includes("retry_state")) opened.exec("alter table sends add column retry_state text");
    if (!columns.includes("forwarded")) opened.exec("alter table sends add column forwarded integer not null default 0");
    if (!columns.includes("mid")) opened.exec("alter table sends add column mid integer");
    opened.exec("create index if not exists sends_talk on sends(talk)");
    return journal = opened;
  }
  return {
    get(device: string, key: string) {
      return db().prepare("select key, hash, message, state, base_mid, wire_hash, quote, device, attachments, retry_state, forwarded, mid from sends where device = ? and key = ?")
        .get(device, key) as Receipt | undefined;
    },
    forTalk(talk: string) {
      return db().prepare("select key, hash, message, state, base_mid, wire_hash, quote, device, attachments, retry_state, forwarded, mid from sends where talk = ? and state = 'dispatched' order by rowid")
        .all(talk) as Receipt[];
    },
    retained(device: string) {
      const rows = db().prepare("select value from sends, json_each(sends.attachments) where device = ?").all(device);
      return new Set(rows.map((row) => String(row.value)));
    },
    /** Any phone's send still names this upload (for one whose own record can't be read, so its phone isn't known). */
    holds(id: string) {
      return !!db().prepare("select 1 from sends, json_each(sends.attachments) where value = ? limit 1").get(id);
    },
    attached(talk: string, device: string, id: string) {
      return !!db().prepare(`select 1 from sends, json_each(sends.attachments)
        where talk = ? and device = ? and state = 'dispatched' and value = ? limit 1`).get(talk, device, id);
    },
    reserve(device: string, key: string, hash: string, message: string, baseline: number, text: string, talk: string, quote: Message["replyTo"], attachments: string[], forwarded = false) {
      db().prepare(`insert into sends (device, key, hash, message, state, base_mid, wire_hash, talk, quote, attachments, forwarded) values (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`)
        .run(device, key, hash, message, baseline, sendHash(text), talk, quote ? JSON.stringify(quote) : null, attachments.length ? JSON.stringify(attachments) : null, Number(forwarded));
    },
    bind(device: string, key: string, mid: number) {
      db().prepare("update sends set mid=? where device=? and key=? and forwarded=1 and mid is null").run(mid, device, key);
    },
    dispatched(device: string, key: string) {
      db().prepare("update sends set state = 'dispatched' where device = ? and key = ?").run(device, key);
    },
    retry(device: string, key: string, text: string) {
      db().prepare("update sends set wire_hash = ?, retry_state = 'attempted' where device = ? and key = ?")
        .run(sendHash(text), device, key);
    },
    refusedRetry(device: string, key: string, wireHash: string | null) {
      // The retry was refused. Keep the first attempt's pending receipt for reconciliation.
      db().prepare("update sends set wire_hash = ?, retry_state = 'refused' where device = ? and key = ?").run(wireHash, device, key);
    },
    forget(device: string, key: string) {
      db().prepare("delete from sends where device = ? and key = ? and state = 'pending'").run(device, key);
    },
  };
}

/** A stored message's words (server/chat-blocks.ts storedWords: plain text, or the text parts of serialized parts, bare
 *  or in Hermes' sentinel-prefixed stored form). */
export const storedText = (content: unknown) => storedWords(content);

export function alreadyAccepted(profile: string, parts: string[], receipt: Receipt) {
  const path = stateDb(profile);
  if (!receipt.wire_hash || !existsSync(path)) return false;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`select ${STORED_CONTENT_SQL} from messages where id > ? and role = 'user'
      and session_id in (select value from json_each(?))`).iterate(receipt.base_mid, JSON.stringify(parts));
    for (const row of rows) if (sendHash(storedText(storedContent(row.content))) === receipt.wire_hash) return true;
    return false;
  } finally { db.close(); }
}
