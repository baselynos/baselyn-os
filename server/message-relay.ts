// Standalone directory and sealed mailbox. This process never imports the OS, its config or its data.
// Only the two owners' OSes have the private keys. The service sees handles, public keys, contacts,
// optional profile pictures, activity and envelope timing/size. Read receipts are inside the envelopes.
import { createServer, type ServerResponse } from "node:http";
import { moderation, expireSafety, validIdentity } from "./message-moderation.ts";
import { cancelCode, codes, isHost, makeCode, takeCode } from "./message-joining.ts";
import { offensive, contactAddress } from "./message-words.ts";
import { isIP } from "node:net";
import { DatabaseSync } from "node:sqlite";
import * as mc from "./messages-crypto.ts";

const DAY = 86400000;
const ID = mc.ID;
export const validHandle = (s: unknown): s is string => typeof s === "string" && /^[a-z][a-z0-9_]{2,23}$/.test(s);
class Refusal extends Error {
  status = 400;
}
function refuse(status = 400): never {
  throw Object.assign(new Refusal(), { status });
}
type Member = {
  sign: string;
  handle: string;
  card: string;
  box: string;
  mode: string;
  seen: number;
  pulse: number;
  presence: number;
  lastSeen: number;
};
type Pair = { id: string; sender: string; recipient: string; state: string };
const MAX = 1100000;
const WAKE_HOLD_MS = 25_000;
const MAX_WAITERS = 1024;
const WAKE_PER_MINUTE = 120;

// Separate ceilings leave ordinary delivery available when the wake pool or its request budget fills.
const GLOBAL_REQUESTS = 300_000;
const GLOBAL_WAITS = 150_000;
const CLIENT_ADDRESS = "x-messages-client-ip";
const loopback = (ip: string) => ip === "::1" || /^(?:::ffff:)?127\./.test(ip);

export function createRelay(file: string, clock = Date.now, { trustClientAddress = false, abuseContact = "", inviteOnly = false } = {}) {
  const contact = contactAddress(abuseContact);
  const db = new DatabaseSync(file);
  db.function("fold_name", { deterministic: true }, s => String(s).normalize("NFKC").toLowerCase());
  db.exec(`PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=2500;
    CREATE TABLE IF NOT EXISTS members(
      sign TEXT PRIMARY KEY, handle TEXT UNIQUE NOT NULL, card TEXT, box TEXT, mode TEXT,
      seen INTEGER, pulse INTEGER, presence INTEGER, lastSeen INTEGER
    );
    CREATE TABLE IF NOT EXISTS reserved_handles(handle TEXT PRIMARY KEY, sign TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS offline_listings(sign TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS photos(sign TEXT PRIMARY KEY, tag TEXT NOT NULL, image TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pairs(
      id TEXT PRIMARY KEY, sender TEXT, recipient TEXT, state TEXT, created INTEGER,
      UNIQUE(sender,recipient)
    );
    CREATE INDEX IF NOT EXISTS incoming ON pairs(recipient);
    CREATE INDEX IF NOT EXISTS active_sender ON pairs(sender) WHERE state='active';
    CREATE INDEX IF NOT EXISTS active_recipient ON pairs(recipient) WHERE state='active';
    CREATE TABLE IF NOT EXISTS mail(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT, pair TEXT, msg TEXT, body TEXT, expires INTEGER,
      UNIQUE(recipient,pair,msg)
    );
    CREATE INDEX IF NOT EXISTS pending ON mail(recipient,seq);
    CREATE INDEX IF NOT EXISTS expiration ON mail(expires);
    CREATE TABLE IF NOT EXISTS used(sign TEXT, nonce TEXT, expires INTEGER, PRIMARY KEY(sign,nonce));
    CREATE INDEX IF NOT EXISTS cleanup ON used(expires);`);
  const safety = moderation(db, file);
  const lets = (sign: string) => inviteOnly && isHost(db, sign); // (a line that's open to anyone has no codes to give)
  const capabilities = (sign: string) => ({ safety: 1, ...(contact && { abuseContact: contact }), ...(lets(sign) && { host: 1 }) });
  const suspended = (sign: string) => db.prepare("SELECT 1 FROM suspended WHERE sign=?").get(sign);
  const member = (key: string) => db.prepare("SELECT * FROM members WHERE sign=?").get(key) as Member | undefined;
  const waiters = new Map<string, (wake: boolean) => void>();
  const activePair = db.prepare(`SELECT 1 FROM pairs WHERE sender=? AND state='active'
    UNION ALL SELECT 1 FROM pairs WHERE recipient=? AND state='active' LIMIT 1`);
  const paired = (sign: string) => !!activePair.get(sign, sign);
  const pendingAfter = db.prepare("SELECT 1 FROM mail WHERE recipient=? AND seq>? AND expires>? LIMIT 1");
  const limits = new Map<string, { start: number; count: number }>();
  let clean = 0;
  function allow(key: string, max: number, now: number) {
    const was = limits.get(key);
    if (!was || now - was.start >= 60000) limits.set(key, { start: now, count: 1 });
    else if (++was.count > max) refuse(429);
  }
  function waitForMail(sign: string, input: unknown, now: number, res: ServerResponse) {
    if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("after" in input) ||
        typeof input.after !== "number" || !Number.isSafeInteger(input.after) || input.after < 0) refuse();
    const me = member(sign);
    if (!me || suspended(sign) || me.mode === "local" || !paired(sign)) refuse(403);
    if (res.destroyed) return;
    if (waiters.has(sign)) refuse(429);
    // Check and install the waiter in the same turn. A committed insert is either here already or can wake this waiter.
    if (pendingAfter.get(sign, input.after, now)) {
      res.end('{"wake":true}');
      return;
    }
    if (waiters.size >= MAX_WAITERS) refuse(429);
    const closed = () => finish(false);
    const finish = (wake: boolean) => {
      clearTimeout(timer);
      waiters.delete(sign);
      res.off("close", closed);
      try {
        if (!res.destroyed) res.end(wake ? '{"wake":true}' : '{"wake":false}');
      } catch { res.destroy(); }
    };
    const timer = setTimeout(closed, WAKE_HOLD_MS);
    timer.unref();
    waiters.set(sign, finish);
    res.once("close", closed);
  }
  function processCall(sign: string, op: string, p: any, now: number, notify: Set<string>, ended: Set<string>) {
    const me = member(sign);
    // A lost erase reply is safe to retry. Suspension never prevents self-erasure.
    if (op === "erase") {
      if (!validHandle(p.confirm) || (me && me.handle !== p.confirm)) refuse();
      if (me) safety.erase(sign, now);
      return { deleted: true };
    }
    if (suspended(sign)) refuse(403);
    if (op === "profile") {
      // First, so a stranger learns nothing here, not even which usernames are taken. (A refusal further down rolls the
      // code back too.)
      if (!me && inviteOnly && !takeCode(db, p.join, clock())) refuse(p.join ? 410 : 428);
      const { handle, mode, presence, lastSeen } = p;
      const photo = mc.profilePhoto(p.photo);
      if (p.photo != null && !photo) refuse();
      if (
        !validHandle(handle) ||
        !["private", "public", "local"].includes(mode) ||
        typeof presence !== "boolean" ||
        typeof lastSeen !== "boolean"
      )
        refuse();
      // An old client or a stale settings screen cannot silently undo a rename.
      if (me && me.handle !== handle && p.previousHandle !== me.handle) refuse(409);
      if (safety.held(handle, now) || db.prepare("SELECT 1 FROM members WHERE handle=? AND sign<>?").get(handle, sign) ||
          db.prepare("SELECT 1 FROM reserved_handles WHERE handle=? AND sign<>?").get(handle, sign)) refuse(409);
      if (me && me.handle !== handle)
        db.prepare("INSERT OR IGNORE INTO reserved_handles VALUES(?,?)").run(me.handle, sign);
      // Older public profiles retain their 90-second lease until explicitly opted in.
      if (mode === "public" && p.offlineSearch === true)
        db.prepare("INSERT OR IGNORE INTO offline_listings VALUES(?)").run(sign);
      else db.prepare("DELETE FROM offline_listings WHERE sign=?").run(sign);
      const card = mc.cardOf(p.card),
        box = mc.boxKeyOf(p.box, sign);
      if (
        !card ||
        card.sign !== sign ||
        !card.name.trim() ||
        card.name.length > 60 ||
        !box ||
        box.createdAt > now + 120000 ||
        now - box.createdAt > 8 * DAY
      )
        refuse();
      if ((me?.handle !== handle && offensive(handle)) ||
          (offensive(card.name) && (!me || JSON.parse(me.card).name !== card.name))) refuse(422);
      db.prepare(
        `INSERT INTO members VALUES(?,?,?,?,?,?,0,?,?)
        ON CONFLICT(sign) DO UPDATE SET handle=excluded.handle, card=excluded.card, box=excluded.box, mode=excluded.mode,
          seen=excluded.seen, pulse=0, presence=excluded.presence, lastSeen=excluded.lastSeen`,
      ).run(sign, handle, JSON.stringify(card), JSON.stringify(box), mode, now, +presence, +lastSeen);
      if (mode === "local" || p.photo === null) db.prepare("DELETE FROM photos WHERE sign=?").run(sign);
      else if (photo) db.prepare("INSERT OR REPLACE INTO photos VALUES(?,?,?)").run(sign, mc.newId(), photo);
      if (mode !== "public") db.prepare("UPDATE pairs SET state='closed' WHERE recipient=? AND state='waiting'").run(sign);
      return { handle, photos: true, editable: true, ...capabilities(sign) };
    }
    if (!me) refuse(403);
    if (op === "codes") {
      if (!lets(sign)) refuse(403);
      if (p.cancel !== undefined && !cancelCode(db, p.cancel)) refuse(404);
      const made = p.make === undefined ? undefined : typeof p.make === "string" ? makeCode(db, p.make, now) ?? refuse(429) : refuse();
      return { codes: codes(db, now), ...(made && { code: made.code, ref: made.ref }) };
    }
    if (op === "block" || op === "report") {
      if (!validIdentity(p.identity) || p.identity === sign) refuse();
      if (op === "block") {
        if (typeof p.on !== "boolean") refuse();
        safety.block(sign, p.identity, p.on, now);
        return { ok: true };
      }
      const result = safety.report(sign, me.handle, p, now);
      if (!result) refuse(result === false ? 429 : 400);
      return result;
    }
    if (me.mode === "local") refuse(403);
    if (op === "search") {
      const q = p.query;
      if (typeof q !== "string" || q.trim().length < 2 || q.length > 60 || !/[\p{L}\p{N}]/u.test(q)) refuse();
      const term = q.trim().normalize("NFKC").toLowerCase();
      return {
        people: db
          .prepare(
            `SELECT handle,card,image FROM members LEFT JOIN photos USING(sign) WHERE mode='public'
        AND (seen>? OR sign IN (SELECT sign FROM offline_listings)) AND sign<>?
        AND sign NOT IN (SELECT sign FROM suspended)
        AND peer_tag(sign) NOT IN (SELECT peer FROM blocked WHERE owner=?)
        AND sign NOT IN (SELECT owner FROM blocked WHERE peer=peer_tag(?))
        AND (instr(handle,?)=1 OR instr(fold_name(json_extract(card,'$.name')),?)>0)
        ORDER BY handle=? DESC, handle LIMIT 20`,
          )
          .all(now - 90000, sign, sign, sign, term, term, term)
          .map((row) => {
            const card = JSON.parse(String(row.card));
            return { handle: row.handle, name: card.name, identity: card.sign, ...(row.image ? { photo: row.image } : {}) };
          }),
      };
    }
    if (op === "connect") {
      if (typeof p.identity !== "string" || p.identity === sign || !validHandle(p.handle)) refuse();
      const to = db.prepare(`SELECT * FROM members WHERE sign=? AND sign NOT IN (SELECT sign FROM suspended)
        AND NOT EXISTS (SELECT 1 FROM blocked WHERE (owner=? AND peer=peer_tag(?)) OR (owner=? AND peer=peer_tag(?)))`)
        .get(p.identity, sign, p.identity, p.identity, sign) as Member | undefined;
      if (!to || to.mode !== "public" || (to.seen <= now - 90000 && !db.prepare("SELECT 1 FROM offline_listings WHERE sign=?").get(to.sign)) || to.handle !== p.handle) refuse(404);
      const found = db
        .prepare("SELECT * FROM pairs WHERE (sender=? AND recipient=?) OR (recipient=? AND sender=?)")
        .get(sign, to.sign, sign, to.sign) as Pair | undefined;
      if (found) {
        if (found.state === "closed") refuse(403);
        return { id: found.id };
      }
      const count = (s: string) =>
        Number(db.prepare("SELECT count(*) n FROM pairs WHERE state<>'closed' AND (sender=? OR recipient=?)").get(s, s)?.n);
      if (
        count(sign) >= 100 ||
        count(to.sign) >= 100 ||
        Number(db.prepare("SELECT count(*) n FROM pairs WHERE recipient=? AND state='waiting'").get(to.sign)?.n) >= 25
      )
        refuse(429);
      const id = mc.newId();
      db.prepare("INSERT INTO pairs VALUES(?,?,?,'waiting',?)").run(id, sign, to.sign, now);
      return { id };
    }
    if (op !== "sync") refuse();
    if (
      !Array.isArray(p.decisions) ||
      p.decisions.length > 200 ||
      !Array.isArray(p.ack) ||
      p.ack.length > 100 ||
      !Array.isArray(p.send) ||
      p.send.length > 100 ||
      typeof p.active !== "boolean"
    )
      refuse();
    const box = mc.boxKeyOf(p.box, sign);
    if (!box || box.createdAt > now + 120000 || now - box.createdAt > 8 * DAY) refuse();
    db.prepare(
      `UPDATE members SET seen=?,box=?,pulse=CASE WHEN ? AND (presence OR lastSeen) THEN ? ELSE pulse END WHERE sign=?`,
    ).run(now, JSON.stringify(box), +p.active, now, sign);
    for (const decision of p.decisions) {
      if (typeof decision?.id !== "string" || !ID.test(decision.id)) refuse();
      if (decision.state === "active")
        db.prepare("UPDATE pairs SET state='active' WHERE id=? AND recipient=? AND state='waiting'").run(decision.id, sign);
      else if (decision.state === "closed") {
        const pair = db.prepare(`UPDATE pairs SET state='closed' WHERE id=? AND state<>'closed'
          AND (sender=? OR recipient=?) RETURNING sender, recipient`).get(decision.id, sign, sign) as
          Pick<Pair, "sender" | "recipient"> | undefined;
        if (pair) { ended.add(pair.sender); ended.add(pair.recipient); }
        db.prepare(
          "DELETE FROM mail WHERE pair IN (SELECT id FROM pairs WHERE id=? AND state='closed' AND (sender=? OR recipient=?))",
        ).run(decision.id, sign, sign);
      } else refuse();
    }
    for (const n of p.ack) {
      if (!Number.isSafeInteger(n)) refuse();
      db.prepare("DELETE FROM mail WHERE recipient=? AND seq=?").run(sign, n);
    }
    const pairs = db.prepare("SELECT * FROM pairs WHERE sender=? OR recipient=?").all(sign, sign) as Pair[];
    const links = pairs
      .filter((pair) => pair.state !== "closed")
      .map((pair) => {
        const outgoing = pair.sender === sign,
          other = member(outgoing ? pair.recipient : pair.sender)!;
        const visible = pair.state === "active" && other.mode !== "local";
        // A private sender shares their photo only after acceptance. Leases expire even on a lost disconnect.
        const listed = other.mode === "public" && db.prepare("SELECT 1 FROM offline_listings WHERE sign=?").get(other.sign);
        const photo = p.photoTags && (other.seen > now - 90000 || listed) && (visible || other.mode === "public")
          ? db.prepare("SELECT tag,image FROM photos WHERE sign=?").get(other.sign) : undefined;
        const known = p.photoTags?.[pair.id];
        return {
          id: pair.id,
          state: pair.state === "active" ? "active" : outgoing ? "waiting" : "asked",
          role: outgoing ? "caller" : "host",
          handle: other.handle,
          ...(photo && known !== photo.tag ? { photoTag: photo.tag, photo: photo.image } :
            !photo && known ? { photo: null } : {}),
          card: JSON.parse(other.card),
          box: JSON.parse(other.box),
          ...(visible && other.presence ? { online: other.pulse > now - 65000 } : {}),
          ...(visible && other.lastSeen && other.pulse ? { lastSeen: other.pulse } : {}),
        };
      });
    const sent: string[] = [];
    const usage = new Map<string, number>();
    for (const v of p.send) {
      const env = mc.envelopeOf(v);
      if (!env) refuse();
      const pair = pairs.find((pair) => pair.id === env.link && pair.state === "active");
      if (!pair) continue;
      const dest = pair.sender === sign ? pair.recipient : pair.sender;
      const body = JSON.stringify(env);
      const used =
        usage.get(dest) ??
        Number(db.prepare("SELECT coalesce(sum(length(body)),0) n FROM mail WHERE recipient=?").get(dest)?.n);
      if (used + body.length > 64 * 1024 * 1024) break;
      usage.set(dest, used + body.length);
      const inserted = db.prepare("INSERT OR IGNORE INTO mail(recipient,pair,msg,body,expires) VALUES(?,?,?,?,?)").run(
        dest,
        pair.id,
        env.id,
        body,
        now + 30 * DAY,
      );
      if (inserted.changes) notify.add(dest);
      sent.push(env.id);
    }
    const mail = [];
    let size = 0;
    for (const row of db.prepare("SELECT seq,body FROM mail WHERE recipient=? ORDER BY seq LIMIT 100").iterate(sign)) {
      size += String(row.body).length;
      if (size > MAX) break;
      mail.push({ seq: row.seq, env: JSON.parse(String(row.body)) });
    }
    const endedIds = db.prepare("SELECT id FROM ended WHERE peer=? AND expires>?").all(sign, now);
    return { links, sent, mail, ...capabilities(sign),
      closed: [...pairs.filter((pair) => pair.state === "closed").map((pair) => pair.id), ...endedIds.map(row => row.id)],
      ...(p.wake === true && { wake: true }) };
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "application/json");
    const started = performance.now();
    try {
      if (req.method === "GET" && req.url === "/health") {
        res.end('{"ok":true}');
        return;
      }
      const path = req.url ?? "",
        op = /^\/v1\/(profile|search|connect|sync|wait|block|report|erase|codes)$/.exec(path)?.[1];
      if (!op || req.method !== "POST") refuse(404);
      const now = clock();
      if (now - clean > 60000) {
        clean = now;
        expireSafety(db, now);
        for (const [key, v] of limits) if (now - v.start > 60000) limits.delete(key);
        db.prepare("DELETE FROM used WHERE expires<?").run(now);
        db.prepare("DELETE FROM mail WHERE expires<?").run(now);
        db.prepare("UPDATE pairs SET state='closed' WHERE state='waiting' AND created<?").run(now - 14 * DAY);
      }
      const peer = req.socket.remoteAddress ?? "";
      const header = trustClientAddress && loopback(peer) ? req.headers[CLIENT_ADDRESS] : undefined;
      const addr = typeof header === "string" && isIP(header) ? header.replace(/^::ffff:/i, "") : peer;
      // A full waiter pool must not spend the ordinary delivery path's request allowance.
      const waiting = op === "wait";
      allow((waiting ? "wait-from:" : "all:") + addr, waiting ? 7200 : 3600, now);
      if (trustClientAddress) allow(waiting ? "global-wait" : "global", waiting ? GLOBAL_WAITS : GLOBAL_REQUESTS, now);
      const sign = req.headers["x-sign"],
        nonce = req.headers["x-nonce"],
        at = Number(req.headers["x-at"]);
      if (
        typeof sign !== "string" ||
        sign.length !== 43 ||
        typeof nonce !== "string" ||
        !ID.test(nonce) ||
        !Number.isSafeInteger(at) ||
        Math.abs(now - at) > 120000
      )
        refuse(401);
      const max = op === "sync" ? MAX : op === "wait" ? 64 : op === "profile" ? 8192 : op === "report" ? 130000 : 4096;
      if (Number(req.headers["content-length"]) > max) refuse(413);
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of req) {
        size += part.length;
        if (size > max) refuse(413);
        parts.push(part);
      }
      const body = Buffer.concat(parts);
      if (Math.abs(clock() - at) > 120000 || !mc.verifyDoor(sign, { method: "POST", path, link: sign, at, nonce, body }, req.headers["x-signature"])) refuse(401);
      if (!db.prepare("INSERT OR IGNORE INTO used VALUES(?,?,?)").run(sign, nonce, now + 250000).changes) refuse(409);
      allow(op + ":" + sign, op === "sync" ? 240 : op === "wait" ? WAKE_PER_MINUTE : op === "search" ? 60 : op === "report" ? 20 : 12, now);
      let input;
      try {
        input = JSON.parse(body.toString());
      } catch {
        refuse();
      }
      if (!input || typeof input !== "object") refuse();
      if (op === "wait") {
        waitForMail(sign, input, now, res);
        return;
      }
      const notify = new Set<string>(), ended = new Set<string>();
      db.exec("BEGIN IMMEDIATE");
      let result: ReturnType<typeof processCall>;
      try {
        result = processCall(sign, op, input, now, notify, ended);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      if (op === "erase") waiters.get(sign)?.(false);
      if (op === "profile" && input.mode === "local") waiters.get(sign)?.(false);
      for (const peer of ended) if (waiters.has(peer) && !paired(peer)) waiters.get(peer)?.(false);
      for (const recipient of notify) waiters.get(recipient)?.(true);
      res.end(JSON.stringify(result));
    } catch (e) {
      res.statusCode = e instanceof Refusal ? e.status : 503;
      // Missing, hidden and blocked destinations use the same short delay outside SQLite.
      if (req.url === "/v1/connect" && res.statusCode === 404)
        await new Promise(resolve => setTimeout(resolve, Math.max(0, 20 - (performance.now() - started))));
      res.end('{"ok":false}');
    }
  });
  const timer = setInterval(() => {
    try { expireSafety(db, clock()); } catch { /* A busy file gets another turn next minute. */ }
  }, 60000).unref();
  server.on("close", () => { clearInterval(timer); db.close(); });
  return server;
}
