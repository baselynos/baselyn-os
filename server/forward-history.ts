// Only a committed send may write a receipt. Readers need its exact row identity and authenticated text.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DATA } from "./config.ts";
import { STORED_CONTENT_SQL, storedContent, storedWords } from "./chat-blocks.ts";
import { redact } from "./redact.ts";
import type { ForwardData } from "../src/lib/outside-material.ts";
import { canonicalForward, forwardSpan, forwardTitle, unpackForward, type ForwardSpan } from "../src/lib/forward-proof.ts";

type Receipt = ForwardSpan & { hash: string; joins: number[]; added?: number };
const digest = (text: string) => createHash("sha256").update(text, "utf16le").digest("hex");
const rowId = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const openingRow = (db: DatabaseSync, root: string) => db.prepare(
  "select id, " + STORED_CONTENT_SQL + " from messages where role = 'user' and session_id = ? order by id limit 1",
).get(root);

mkdirSync(DATA, { recursive: true });
const file = join(DATA, "forward-history.sqlite");
if (!existsSync(file)) { try { writeFileSync(file, "", { flag: "wx", mode: 0o600 }); } catch (error) { if (!existsSync(file)) throw error; } }
chmodSync(file, 0o600);
const book = new DatabaseSync(file);
book.exec(`
  pragma journal_mode = wal;
  pragma busy_timeout = 5000;
  create table if not exists receipts (
    seq integer primary key autoincrement, profile text not null, root text not null, mid integer not null,
    proof text not null, bytes integer not null, opening integer not null, unique(profile, root, mid)
  );
  create table if not exists renamed (
    profile text not null, root text not null, title text, primary key(profile, root)
  ) without rowid;
`);
const find = book.prepare("select proof from receipts where profile = ? and root = ? and mid = ?");
const stamp = book.prepare("select seq from receipts where profile = ? and root = ? order by seq");
export const receiptVersion = (profile: string, root: string) => stamp.all(profile, root).map(row => row.seq).join(",");
const MAX_RECEIPTS = 32, MAX_CHATS = 2000, MAX_BYTES = 16 * 1024 * 1024;
let changed: (() => void) | undefined;
export function onForwardHistoryChange(notify: () => void) { changed = notify; }

function save(profile: string, root: string, mid: number, opening: boolean, receipt: Receipt) {
  const proof = JSON.stringify(receipt);
  const bytes = Buffer.byteLength(proof) + Buffer.byteLength(profile) + Buffer.byteLength(root) + 64;
  if (bytes > MAX_BYTES) return false;
  book.exec("begin immediate");
  try {
    const prior = find.get(profile, root, mid);
    if (prior) {
      book.exec("commit");
      return prior.proof === proof;
    }
    book.prepare("insert into receipts(profile, root, mid, proof, bytes, opening) values (?, ?, ?, ?, ?, ?)")
      .run(profile, root, mid, proof, bytes, Number(opening));
    book.prepare(`delete from receipts where seq in (select seq from receipts where profile = ? and root = ?
      order by opening desc, seq desc limit -1 offset ?)`).run(profile, root, MAX_RECEIPTS);
    book.prepare(`delete from receipts where (profile, root) in (select profile, root from receipts group by profile, root
      order by max(seq) desc limit -1 offset ?)`).run(MAX_CHATS);
    const used = Number(book.prepare("select coalesce(sum(bytes), 0) as bytes from receipts").get()?.bytes);
    if (used > MAX_BYTES) {
      book.prepare(`delete from receipts where seq in (select seq from
        (select seq, sum(bytes) over (order by opening, seq) - bytes as previous from receipts)
        where previous < ?)`).run(used - MAX_BYTES);
    }
    book.exec("commit");
  } catch (error) { book.exec("rollback"); throw error; }
  changed?.();
  return !!find.get(profile, root, mid);
}

function partJoins(wire: string, parts: string[]) {
  const joins: number[] = [];
  let at = 0, pos = 0;
  for (const part of parts.slice(0, -1)) {
    at += part.length;
    pos += canonicalForward(part).length;
    if (wire[at] === "\n") {
      at++;
      if (!part.endsWith("\r")) pos++;
    } else if (!part.endsWith("\r")) joins.push(pos++);
    // CR + an injected LF still normalizes to the original single separator.
  }
  return joins;
}

function unjoin(wire: string, joins: number[]) {
  let start = 0;
  const chunks: string[] = [];
  for (const i of joins) {
    if (!Number.isSafeInteger(i) || i < start || wire[i] !== "\n") return;
    chunks.push(wire.slice(start, i));
    start = i + 1;
  }
  return chunks.join("") + wire.slice(start);
}

/** An agent's chats, to read for a receipt. Busy for a moment (its agent is writing, or somebody closes it): waited for.
 *  A receipt is only ever written right after the send, so giving up at once loses the quote for good. */
export function readable(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("pragma busy_timeout = 2000");
  return db;
}

/** Web and direct phone adapter. The committed row must still belong to this chat and match the full input. */
export function recordForward(profile: string, root: string, wire: string, data: ForwardData, mid: number, path: string,
  parts = [wire], sessions = [root]) {
  if (!rowId(mid) || !existsSync(path)) return false;
  const span = forwardSpan(data, wire);
  const stored = canonicalForward(parts.join("\n"));
  const joins = partJoins(wire, parts);
  if (!span || unjoin(stored, joins) !== canonicalForward(wire)) return false;
  const db = readable(path);
  try {
    const row = db.prepare("select session_id, " + STORED_CONTENT_SQL + " from messages where id=? and role='user'").get(mid);
    if (!row || typeof row.session_id !== "string" || !sessions.includes(row.session_id)
      || canonicalForward(storedWords(storedContent(row.content))) !== stored) return false;
    return save(profile, root, mid, openingRow(db, root)?.id === mid, { ...span, joins, hash: digest(stored) });
  } finally { db.close(); }
}

/** Hermes 1.0.3's session authority uses the SSE run ID as the API admission's request ID.
 *  An admission without exactly one settled row receipt is an unanswered identity. */
export function apiForwardRow(db: DatabaseSync, root: string, run: string): number | null | undefined {
  if (!db.prepare("select 1 from sqlite_schema where type='table' and name='session_admissions'").get()) return;
  const admission = db.prepare("select admission_id, status from session_admissions where principal_id='api' and target_session_id=? and request_id=?").get(root, run);
  if (!admission) return;
  if (admission.status !== "terminal" || !db.prepare("select 1 from sqlite_schema where type='table' and name='state_meta'").get()) return null;
  const row = db.prepare(`
    select json_extract(value, '$.result.persisted_turn.user_row_id') as mid
    from state_meta where key=? and json_valid(value)
    `).get("gateway.admission.result.v1." + admission.admission_id);
  return rowId(row?.mid) ? row.mid : null;
}

/** Private Home socket only, after a commit. The send proof covers the wrapper before Hermes inserts
 *  the phone's quoted file block. Authenticate the complete stored text after checking that insertion. */
export function recordPhoneForward(profile: string, root: (sid: string) => string, path: string,
  route: string, request: string, hash: string, length: number, span: ForwardSpan) {
  if (!existsSync(path)) return false;
  const db = readable(path);
  try {
    const principalFor = (p: string | null) => "messaging:" + JSON.stringify([p, "bwapp", route, null, "bwapp-owner"]);
    const rows = db.prepare(`
      select a.principal_id, a.payload_json, m.session_id, m.id, ${STORED_CONTENT_SQL} from session_admissions a
      join sessions s on s.id=a.target_session_id and s.source='bwapp'
      join messages m on m.session_id=s.id and m.platform_message_id=a.request_id and m.role='user'
      where a.request_id=? and a.principal_id in (?, ?)`).all(request, principalFor(profile), principalFor(null));
    const matches = rows.flatMap(row => {
      try {
        const { native_text_v1: native } = JSON.parse(String(row.payload_json));
        const { source, event } = native;
        const principal = principalFor(source.profile ?? null);
        const admitted = !native.automation && row.principal_id === principal && source.platform === "bwapp"
          && source.chat_type === "dm" && source.thread_id == null && source.chat_id === route
          && source.message_id === request && source.user_id === "bwapp-owner" && (source.profile == null || source.profile === profile)
          && event.message_id === request && event.user_id === "bwapp-owner" && event.allow_gateway_control === false;
        return admitted && typeof event.text === "string" ? [{ row, eventText: event.text }] : [];
      } catch { return []; }
    });
    if (matches.length !== 1) return false;
    const { row, eventText } = matches[0], mid = row.id;
    if (!rowId(mid)) return false;
    const stored = canonicalForward(storedWords(storedContent(row.content)));
    if (canonicalForward(eventText) !== stored) return false;
    const end = "\n\nEnd of outside material.";
    const insert = length - end.length;
    if (insert < 0 || stored.length < length || !stored.endsWith(end)) return false;
    const base = stored.slice(0, insert) + end;
    if (digest(base) !== hash || span.start + span.length !== length || !unpackForward(base, span)) return false;
    const added = stored.slice(insert, -end.length);
    if (added && !/^\n> \n> \[Files from the outside source quoted above — saved on this machine\](?:\n> Saved at [^\n]+)+$/.test(added)) return false;
    const sid = root(String(row.session_id));
    return save(profile, sid, mid, openingRow(db, sid)?.id === mid, { ...span, joins: [], added: added.length, hash: digest(stored) });
  } catch { return false; } finally { db.close(); }
}

export function forwardReader(profile: string, root: string) {
  if (!receiptVersion(profile, root)) return;
  return (wire: string, mid: number) => {
    if (!rowId(mid)) return;
    const row = find.get(profile, root, mid);
    if (!row || typeof row.proof !== "string") return;
    let receipt: Receipt;
    try { receipt = JSON.parse(row.proof); } catch { return; }
    if (!receipt || !Array.isArray(receipt.joins)) return;
    const stored = canonicalForward(wire);
    if (digest(stored) !== receipt.hash) return;
    let text = unjoin(stored, receipt.joins);
    if (text === undefined) return;
    if (receipt.added) {
      const at = receipt.start + receipt.length - "\n\nEnd of outside material.".length;
      if (!Number.isSafeInteger(receipt.added) || receipt.added < 0 || at < 0 || at + receipt.added > text.length) return;
      text = text.slice(0, at) + text.slice(at + receipt.added);
    }
    return unpackForward(text, receipt);
  };
}

export function keepRename(profile: string, root: string, title?: string) {
  book.prepare("insert into renamed values (?, ?, ?) on conflict(profile,root) do update set title=excluded.title")
    .run(profile, root, title?.trim() || null);
  changed?.();
}

const rename = book.prepare("select title from renamed where profile=? and root=?");

function titleOfOpening(profile: string, root: string, db: DatabaseSync) {
  const read = forwardReader(profile, root);
  if (!read) return;
  const row = openingRow(db, root);
  const view = row && rowId(row.id) && read(storedWords(storedContent(row.content)), row.id);
  if (view) return redact(forwardTitle(view)).replace(/\s+/g, " ").trim().slice(0, 120).replace(/[\uD800-\uDBFF]$/, "") || undefined;
}

export function forwardHistoryTitle(profile: string, root: string, db: DatabaseSync) {
  const named = rename.get(profile, root);
  return named ? typeof named.title === "string" ? named.title : undefined : titleOfOpening(profile, root, db);
}

export function firstForwardTitle(profile: string, root: string, path: string) {
  const named = rename.get(profile, root);
  if (named) return typeof named.title === "string" ? named.title : undefined;
  if (!receiptVersion(profile, root) || !existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try { return titleOfOpening(profile, root, db); }
  catch { return; } finally { db.close(); }
}
