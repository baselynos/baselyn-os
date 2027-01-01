// Who may join the line. A line that's invite only (scripts/messages-service.ts) takes a new member with a join code and
// turns everyone else away; the members it has stay, code or no code. A code works once and runs out by itself. It's shown
// one time, to the person who made it: the mailbox keeps a digest, so nobody reading its database can join with one.
// Codes come from a host (a member the operator named, over the signed /v1/codes) or from the operator
// (scripts/messages-moderation.ts). Like the rest of the mailbox, this never touches an OS or its data.
import { createHash, randomInt } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { newId } from "./messages-crypto.ts";

export const CODE_DAYS = 14;
const OPEN_AT_ONCE = 50, DAY = 86_400_000;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I, O, 0 or 1: it may be read out over a phone
/** Made in the database; safe to ask for again. */
export function joinTables(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS join_codes(digest TEXT PRIMARY KEY, ref TEXT UNIQUE NOT NULL, who TEXT NOT NULL, made INTEGER NOT NULL, used INTEGER, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS expire_join_codes ON join_codes(expires);
    CREATE TABLE IF NOT EXISTS line_hosts(sign TEXT PRIMARY KEY);`);
}
/** A code as somebody typed it (small letters, no dashes, spaces) is the same code. Anything that can't be one is null. */
const digestOf = (said: unknown) => {
  const letters = typeof said === "string" && said.length <= 100 ? said.toUpperCase().replace(/[\s-]/g, "") : "";
  return letters.length === 16 && [...letters].every((c) => LETTERS.includes(c)) ? createHash("sha256").update(`join/${letters}`).digest("hex") : null;
};

export type JoinCode = { ref: string; who: string; made: number; used: number | null; expires: number };
/** A new code for one person: 16 letters in fours. Null when too many are still open. */
export function makeCode(db: DatabaseSync, who: unknown, now: number): (JoinCode & { code: string }) | null {
  if (Number(db.prepare("SELECT count(*) n FROM join_codes WHERE used IS NULL AND expires>?").get(now)?.n) >= OPEN_AT_ONCE) return null;
  const code = Array.from({ length: 16 }, (_, i) => (i && i % 4 === 0 ? "-" : "") + LETTERS[randomInt(LETTERS.length)]).join("");
  const row = { ref: newId(8), who: String(who ?? "").replace(/\s+/g, " ").trim().slice(0, 60), made: now, used: null, expires: now + CODE_DAYS * DAY };
  db.prepare("INSERT INTO join_codes(digest,ref,who,made,expires) VALUES(?,?,?,?,?)").run(digestOf(code)!, row.ref, row.who, row.made, row.expires);
  return { ...row, code };
}
/** The open ones first (there are never more than OPEN_AT_ONCE, so a long history can't push one out of reach), then who joined. */
export const codes = (db: DatabaseSync, now: number) => db.prepare("SELECT ref,who,made,used,expires FROM join_codes WHERE expires>? ORDER BY used IS NOT NULL, made DESC, rowid DESC LIMIT 200").all(now) as JoinCode[];
/** One that's been used is history, and stays until it runs out. */
export const cancelCode = (db: DatabaseSync, ref: unknown) => typeof ref === "string" && !!db.prepare("DELETE FROM join_codes WHERE ref=? AND used IS NULL").run(ref).changes;
/** Use a code up, inside the caller's transaction: if the joining itself is refused after this, the code is still good. */
export function takeCode(db: DatabaseSync, said: unknown, now: number): boolean {
  const digest = digestOf(said);
  return !!digest && db.prepare("UPDATE join_codes SET used=? WHERE digest=? AND used IS NULL AND expires>?").run(now, digest, now).changes === 1;
}
export const isHost = (db: DatabaseSync, sign: string) => !!db.prepare("SELECT 1 FROM line_hosts WHERE sign=?").get(sign);

/** The operator's commands about joining; undefined for anything else. */
export function joinCommand(db: DatabaseSync, action: string, about: string | undefined, now: number): unknown {
  const named = () => db.prepare("SELECT sign FROM members WHERE handle=?").get(String(about ?? "").trim().replace(/^@/, "").toLowerCase())?.sign as string | undefined;
  if (action === "make-code") return makeCode(db, about, now) ?? undefined;
  if (action === "codes" && !about) return codes(db, now);
  if (action === "cancel-code") return cancelCode(db, about) ? { ok: true } : undefined;
  if (action === "hosts" && !about) return db.prepare("SELECT handle FROM members WHERE sign IN (SELECT sign FROM line_hosts) ORDER BY handle").all().map((r) => r.handle);
  if (action !== "host" && action !== "unhost") return undefined;
  const sign = named();
  if (!sign) return undefined;
  db.prepare(action === "host" ? "INSERT OR IGNORE INTO line_hosts VALUES(?)" : "DELETE FROM line_hosts WHERE sign=?").run(sign);
  return { ok: true };
}
