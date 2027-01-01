import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { newId, unb64u } from "./messages-crypto.ts";
import { reasons } from "./message-words.ts";
import { joinCommand, joinTables } from "./message-joining.ts";

const DAY = 86400000;
export function validIdentity(key: unknown): key is string {
  try { unb64u(key, 32); return true; } catch { return false; }
}

// Keep holds useful across restarts without putting the lookup key into database copies.
export function moderation(db: DatabaseSync, file: string) {
  db.exec(`
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS blocked(owner TEXT, peer TEXT, PRIMARY KEY(owner,peer));
    CREATE INDEX IF NOT EXISTS blocked_peer ON blocked(peer);
    CREATE TABLE IF NOT EXISTS suspended(sign TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS ended(peer TEXT, id TEXT, expires INTEGER, PRIMARY KEY(peer,id));
    CREATE INDEX IF NOT EXISTS expire_ended ON ended(expires);
    CREATE TABLE IF NOT EXISTS holds(digest TEXT PRIMARY KEY, expires INTEGER);
    CREATE INDEX IF NOT EXISTS expire_holds ON holds(expires);
    CREATE TABLE IF NOT EXISTS reports(
      ref TEXT PRIMARY KEY, at INTEGER, reporter TEXT, reporterHandle TEXT, subject TEXT, subjectHandle TEXT,
      reason TEXT, note TEXT, messages TEXT, closed INTEGER, expires INTEGER
    );
    CREATE INDEX IF NOT EXISTS expire_reports ON reports(expires);
    CREATE INDEX IF NOT EXISTS daily_reports ON reports(reporter,at);
  `);
  joinTables(db);
  const path = file + ".holds-key";
  if (file !== ":memory:" && !existsSync(path)) {
    if (db.prepare("SELECT 1 FROM holds UNION ALL SELECT 1 FROM blocked LIMIT 1").get()) throw new Error("Restore the mailbox username hold key.");
    writeFileSync(path, randomBytes(32), { mode: 0o600, flag: "wx" });
  }
  const key = file === ":memory:" ? randomBytes(32) : readFileSync(path);
  if (key.length !== 32) throw new Error("Invalid mailbox username hold key.");
  const hash = (s: string) => createHmac("sha256", key).update(s).digest("hex");
  // A block belongs to its author. If the other account is erased, the author's
  // choice still applies to that signing identity, without retaining its public key.
  const peerTag = (sign: string) => hash("blocked/" + sign);
  db.function("peer_tag", { deterministic: true }, value => peerTag(String(value)));
  const held = (handle: string, now: number) => db.prepare("SELECT 1 FROM holds WHERE digest=? AND expires>?").get(hash(handle), now);
  function erase(sign: string, now: number) {
    for (const row of db.prepare("SELECT handle FROM members WHERE sign=? UNION SELECT handle FROM reserved_handles WHERE sign=?").all(sign, sign))
      db.prepare("INSERT OR REPLACE INTO holds VALUES(?,?)").run(hash(String(row.handle)), now + 90 * DAY);
    // The other OS needs just its own key and the old link id.
    db.prepare(`INSERT OR REPLACE INTO ended SELECT CASE WHEN sender=? THEN recipient ELSE sender END,id,?
      FROM pairs WHERE sender=? OR recipient=?`).run(sign, now + 30 * DAY, sign, sign);
    db.prepare("DELETE FROM mail WHERE pair IN (SELECT id FROM pairs WHERE sender=? OR recipient=?)").run(sign, sign);
    db.prepare("DELETE FROM pairs WHERE sender=? OR recipient=?").run(sign, sign);
    db.prepare("DELETE FROM ended WHERE peer=?").run(sign);
    db.prepare("DELETE FROM blocked WHERE owner=?").run(sign);
    for (const table of ["photos", "offline_listings", "reserved_handles", "line_hosts", "members"])
      db.prepare("DELETE FROM " + table + " WHERE sign=?").run(sign);
  }
  function block(sign: string, peer: string, on: boolean, now: number) {
    if (on) {
      db.prepare("INSERT OR IGNORE INTO blocked VALUES(?,?)").run(sign, peerTag(peer));
      // An ordinary closed pair blocks future requests forever. Move this one to the
      // same short-lived closure notices as an erase, so unblock permits a fresh id.
      const pair = db.prepare(`DELETE FROM pairs WHERE (sender=? AND recipient=?) OR (sender=? AND recipient=?) RETURNING id`)
        .get(sign, peer, peer, sign);
      if (pair) {
        db.prepare("DELETE FROM mail WHERE pair=?").run(pair.id);
        for (const who of [sign, peer])
          db.prepare("INSERT OR REPLACE INTO ended VALUES(?,?,?)").run(who, pair.id, now + 30 * DAY);
      }
    } else db.prepare("DELETE FROM blocked WHERE owner=? AND peer=?").run(sign, peerTag(peer));
  }
  function report(sign: string, handle: string, p: any, now: number) {
    const { identity, reason, note = "", messages = [] } = p;
    if (!reasons.includes(reason) || typeof note !== "string" || note.length > 1000 ||
        !Array.isArray(messages) || messages.length > 10 ||
        messages.some(m => !Number.isSafeInteger(m?.at) || m.at <= 0 || typeof m.text !== "string" || m.text.length > 2000))
      return null;
    if (Number(db.prepare("SELECT count(*) AS n FROM reports WHERE reporter=? AND at>?").get(sign, now - DAY)?.n) >= 20 ||
        Number(db.prepare("SELECT count(*) AS n FROM reports").get()?.n) >= 10000) return false;
    const ref = newId(8);
    const subject = db.prepare("SELECT handle FROM members WHERE sign=?").get(identity);
    db.prepare("INSERT INTO reports VALUES(?,?,?,?,?,?,?,?,?,NULL,?)").run(ref, now, sign, handle, identity,
      subject?.handle ?? null, reason, note, JSON.stringify(messages.map(({ at, text }: any) => ({ at, text }))), now + 365 * DAY);
    return { ok: true, ref };
  }
  return { held, erase, block, report };
}

export function expireSafety(db: DatabaseSync, now: number) {
  for (const table of ["reports", "ended", "holds", "join_codes"]) db.prepare("DELETE FROM " + table + " WHERE expires<=?").run(now);
}

// Local operator only. Never called from a web route. JSON escapes terminal controls in user input.
export function moderate(db: DatabaseSync, action: string, id: string | undefined, now = Date.now()) {
  db.exec("PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON; BEGIN IMMEDIATE");
  try {
    joinTables(db);
    expireSafety(db, now);
    let value: unknown;
    if (action === "count" && !id) value = db.prepare("SELECT count(*) n FROM reports WHERE closed IS NULL").get()?.n;
    else if (action === "list" && !id) value = db.prepare("SELECT ref,at,reason FROM reports WHERE closed IS NULL ORDER BY at").all();
    else if (action === "show" && id) {
      const row = db.prepare("SELECT * FROM reports WHERE ref=?").get(id);
      if (row) value = { ...row, messages: JSON.parse(String(row.messages)) };
    } else if (action === "close" && id) {
      value = db.prepare("UPDATE reports SET closed=?,expires=min(expires,?) WHERE ref=? AND closed IS NULL RETURNING ref")
        .get(now, now + 90 * DAY, id);
    } else if (action === "suspend" && validIdentity(id)) {
      db.prepare("INSERT OR IGNORE INTO suspended VALUES(?)").run(id);
      db.prepare("DELETE FROM mail WHERE pair IN (SELECT id FROM pairs WHERE sender=? OR recipient=?)").run(id, id);
      db.prepare("UPDATE pairs SET state='closed' WHERE sender=? OR recipient=?").run(id, id);
      value = { ok: true };
    } else if (action === "restore" && validIdentity(id)) {
      db.prepare("DELETE FROM suspended WHERE sign=?").run(id);
      value = { ok: true };
    } else value = joinCommand(db, action, id, now);
    if (value === undefined) throw new Error("Check the action, reference or identity.");
    db.exec("COMMIT");
    return value;
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}
