// The Finance lock (for showing the OS to someone without showing them the money): a
// 4 to 6 digit PIN between the owner's sign-in and the money. The server enforces it, so a locked screen has no numbers to
// show, not just hidden ones. Off until a PIN is set.
//   • Only the owner's sign-in is ever locked. A family sign-in already reads Finance on her own device, and the crew makes
//     documents through /os/api/agent/*, neither of which goes through here.
//   • Making a new invoice or quote stays open, along with the client list it needs; looking at what's on file doesn't.
//   • An unlock is a session cookie for this browser, gone after the idle time he picked (15 minutes unless he changes it,
//     Finance → Lock after) or the Lock button. Any request to Finance counts as use, and the page sends one a minute while
//     he's using the OS at all. It lasts through a restart of the OS ("it locks hella quickly": four
//     deploys that afternoon each locked him out): the unlocks are kept as hashes with their end time in
//     data/finance-lock-sessions.json (600), so a deploy isn't a lock but the idle time still is.
//   • Only a scrypt hash is kept (data/finance-lock.json, mode 600). Forgot it: the OS login resets it.
//   • It fails closed (build 10 review, 2026-12-02): only a lock file that isn't there means no PIN. One that can't be
//     read, isn't JSON or doesn't hold a hash is a PIN nobody can check: Finance stays locked, the phone's import is
//     refused, and the OS login (reset) is the way out.
//   • Five wrong tries wait 15 minutes, counted against everyone and kept in data/finance-lock-tries.json (600), so a
//     restart doesn't hand out five more guesses. The wait is checked before the PIN file is read or anything is hashed.
//     With a PIN set, that record missing, damaged or out of range is a wait, and a wrong try it can't take is answered
//     as locked (build 10 review, 2026-12-02).
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import { config, DATA } from "./config.ts";
import * as people from "./people.ts";

const FILE = join(DATA, "finance-lock.json");
const MAX_TRIES = 5, WAIT_MS = 15 * 60_000;
export const LOCK_AFTER = [5, 15, 30, 60, 120];
const COOKIE = "bwosfin";
// Unlocks, by the hash of the cookie's value, so the file never holds anything a browser could send back.
const KEPT = join(DATA, "finance-lock-sessions.json");
const key = (id: string) => createHash("sha256").update(id).digest("hex");
const sessions = new Map<string, number>();
try { for (const [k, until] of Object.entries(JSON.parse(readFileSync(KEPT, "utf8")) as Record<string, number>)) if (until > Date.now()) sessions.set(k, until); } catch { /* none kept */ }
let keptAt = 0;
/** Write the unlocks down: at once when one opens or closes, at most every 20 s while one is only being used. */
function keep(now = false) {
  if (!now && Date.now() - keptAt < 20_000) return;
  keptAt = Date.now();
  try {
    mkdirSync(dirname(KEPT), { recursive: true });
    const tmp = `${KEPT}.tmp`;
    writeFileSync(tmp, JSON.stringify(Object.fromEntries([...sessions].filter(([, until]) => until > Date.now()))), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, KEPT);
  } catch { /* the unlock still holds in memory */ }
}
// Wrong tries and the wait, on disk the same way: a restart mid-wait still waits. With a PIN set, a record that's missing,
// can't be read, or holds a count or a deadline out of range is a wait (build 10 review, 2026-12-02: deleting it handed out
// five more guesses). The record is written when a PIN is set; an OS that had a PIN before records existed gets a fresh
// one once, on its first start with this code (the mark beside it says that's been done).
const TRIES = join(DATA, "finance-lock-tries.json"), MARK = join(DATA, "finance-lock-tries.mark");
let tries = 0, waitUntil = 0;
/** Writes the count and the wait down; false when it couldn't. */
function keepTries() {
  try {
    mkdirSync(dirname(TRIES), { recursive: true });
    const tmp = `${TRIES}.tmp`;
    writeFileSync(tmp, JSON.stringify({ tries, waitUntil }), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, TRIES);
    return true;
  } catch {
    console.warn("[finance] Could not save the Finance lock's wrong tries.");
    return false;
  }
}
function marked() {
  if (existsSync(MARK)) return;
  try { writeFileSync(MARK, "", { mode: 0o600 }); chmodSync(MARK, 0o600); }
  catch { console.warn("[finance] Could not save the Finance lock's record mark."); }
}
const waitNow = () => { tries = 0; waitUntil = Date.now() + WAIT_MS; keepTries(); };
function loadTries() {
  let text: string;
  try { text = readFileSync(TRIES, "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[finance] The Finance lock's record of wrong tries can't be read. Waiting 15 minutes before the next try.");
      return waitNow();
    }
    if (!existsSync(MARK)) { if (keepTries()) marked(); return; } // the first start with records: a fresh one, once
    if (existsSync(FILE)) {
      console.warn("[finance] The Finance lock's record of wrong tries is missing. Waiting 15 minutes before the next try.");
      return waitNow();
    }
    return; // no PIN: nothing to guard
  }
  let kept: { tries?: unknown; waitUntil?: unknown } | null = null;
  try { kept = JSON.parse(text); } catch { /* checked below */ }
  const count = kept?.tries, until = kept?.waitUntil;
  if (!kept || typeof kept !== "object" || Array.isArray(kept) || !Number.isInteger(count) || (count as number) < 0 || (count as number) >= MAX_TRIES
    || typeof until !== "number" || !Number.isFinite(until) || until < 0 || until > Date.now() + WAIT_MS) {
    console.warn("[finance] The Finance lock's record of wrong tries can't be read. Waiting 15 minutes before the next try.");
    return waitNow();
  }
  tries = count as number;
  waitUntil = until;
  marked();
}
loadTries();

export class LockError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Stored = { salt: string; hash: string; minutes?: number };
const UNREADABLE = "Finance's lock can't be read on your OS. Check it on the OS.";
let warned = 0;
/** The PIN on file: null only when there is no file at all. Anything else that isn't a PIN hash is "broken". */
function stored(): Stored | null | "broken" {
  let s: unknown;
  try { s = JSON.parse(readFileSync(FILE, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    s = undefined;
  }
  const v = s as Partial<Stored> | null | undefined;
  if (v && typeof v === "object" && !Array.isArray(v) && typeof v.salt === "string" && /^[a-f0-9]{2,128}$/.test(v.salt)
    && typeof v.hash === "string" && /^[a-f0-9]{64}$/.test(v.hash)) return v as Stored;
  if (Date.now() - warned > 60_000) { warned = Date.now(); console.warn("[finance] The Finance lock file can't be read. Finance stays locked."); }
  return "broken";
}
/** The PIN on file, or a LockError when there's one nobody can check. */
function pinOnFile() {
  const s = stored();
  if (s === "broken") throw new LockError(503, UNREADABLE);
  return s;
}
const hashOf = (pin: string, salt: string) => scryptSync(pin, salt, 32).toString("hex");
/** Throws the LockError for a lock file that's there but can't be read; nothing otherwise. */
export const readable = () => { pinOnFile(); };
/** A PIN is set, or a lock file is there that can't be read (which is locked too). */
export const isSet = () => stored() !== null;
const minutes = () => { const s = stored(), m = s && s !== "broken" ? s.minutes : undefined; return LOCK_AFTER.includes(m as number) ? (m as number) : 15; };
const idleMs = () => minutes() * 60_000;

function matches(pin: string) {
  const s = pinOnFile();
  if (!s) return false;
  const a = Buffer.from(hashOf(pin, s.salt), "hex"), b = Buffer.from(s.hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
/** A wrong try counts against everyone: the PIN is short, so guessing has to stay slow. The wait is checked before
 *  `check` runs, so a caller who has to wait costs no read and no hashing. */
const WAIT = "Too many wrong tries. Wait 15 minutes.";
function attempt(check: () => boolean) {
  if (Date.now() < waitUntil) throw new LockError(429, WAIT);
  if (check()) { if (tries) { tries = 0; keepTries(); } return; }
  if (++tries >= MAX_TRIES) { tries = 0; waitUntil = Date.now() + WAIT_MS; keepTries(); throw new LockError(429, WAIT); }
  // A wrong try that can't be written down would be forgotten by the next restart: it's answered as locked instead.
  if (!keepTries()) { tries = 0; waitUntil = Date.now() + WAIT_MS; throw new LockError(429, WAIT); }
  throw new LockError(401, `That's not it. ${MAX_TRIES - tries} ${MAX_TRIES - tries === 1 ? "try" : "tries"} left.`);
}
function write(pin: string) {
  if (!/^\d{4,6}$/.test(pin)) throw new LockError(400, "The PIN has to be 4 to 6 digits.");
  const salt = randomBytes(16).toString("hex"), tmp = `${FILE}.tmp`;
  mkdirSync(dirname(FILE), { recursive: true });
  // The record of wrong tries comes with the PIN: without it, a PIN on file waits (above).
  if (!keepTries()) throw new LockError(503, "Finance's lock couldn't be saved on your OS. Try again.");
  marked();
  writeFileSync(tmp, JSON.stringify({ salt, hash: hashOf(pin, salt), minutes: minutes() }), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
  sessions.clear();
  keep(true);
}

const sessionOf = (req: IncomingMessage) => (req.headers.cookie ?? "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]+)`))?.[1] ?? "";
function live(req: IncomingMessage, touch: boolean) {
  const id = sessionOf(req), k = id ? key(id) : "", until = sessions.get(k);
  if (!until) return false;
  if (until < Date.now()) { sessions.delete(k); keep(true); return false; }
  if (touch) { sessions.set(k, Date.now() + idleMs()); keep(); }
  return true;
}
const opened = () => {
  const id = randomBytes(24).toString("hex");
  sessions.set(key(id), Date.now() + idleMs());
  keep(true);
  return `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/os/api`;
};
const closed = () => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/os/api; Max-Age=0`;

/** What still opens with Finance locked: the lock itself, and making a new document with its client list. */
const OPEN: [string, RegExp][] = [
  ["GET", /^\/os\/api\/finance\/lock$/], ["POST", /^\/os\/api\/finance\/lock\/(unlock|lock|set|reset)$/],
  ["GET", /^\/os\/api\/finance\/studio$/], ["GET", /^\/os\/api\/finance\/clients$/], ["POST", /^\/os\/api\/finance\/clients$/],
  ["POST", /^\/os\/api\/finance\/invoices\/make$/], ["POST", /^\/os\/api\/finance\/quotes$/],
];
/** Should this request be turned away because Finance is locked? */
export function blocks(req: IncomingMessage, pathname: string, method: string) {
  if (!pathname.startsWith("/os/api/finance/")) return false;
  const s = stored();
  if (s === null) return false;
  if (people.personOf(req)?.role !== "owner") return false;
  if (OPEN.some(([m, re]) => m === method && re.test(pathname))) return false;
  // A lock nobody can check keeps everything locked, an unlock from before included.
  return s === "broken" || !live(req, true);
}

export const status = (req: IncomingMessage) => {
  const s = stored();
  return { set: s !== null, unlocked: s === null || (s !== "broken" && live(req, false)) };
};
export function unlock(pin: string) { attempt(() => matches(String(pin ?? ""))); return opened(); }
/** The owner's phone (finance.import on the phone line): the same PIN, the same tries and the same 15-minute wait as
 *  unlocking here, but no session: every call proves it again. Throws LockError (401 with the tries left, 429 while
 *  waiting). Nothing to check while no PIN is set. The PIN is never kept, logged or put in an error. */
export function check(pin: unknown) {
  if (!isSet()) return;
  attempt(() => typeof pin === "string" && pin.length <= 64 && matches(pin));
}
export const lock = (req: IncomingMessage) => { sessions.delete(key(sessionOf(req))); keep(true); return closed(); };
/** How long Finance stays open with nobody using the OS. Asking is itself use (the page asks once a minute while he's there). */
export const time = () => ({ minutes: minutes(), choices: LOCK_AFTER });
export function setTime(input: unknown) {
  const m = Number(input), s = pinOnFile();
  if (!LOCK_AFTER.includes(m)) throw new LockError(400, `Pick one of ${LOCK_AFTER.join(", ")} minutes.`);
  if (!s) throw new LockError(409, "Set a PIN first.");
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...s, minutes: m }), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, FILE);
  for (const k of sessions.keys()) sessions.set(k, Date.now() + m * 60_000);
  keep(true);
  return time();
}
/** A first PIN, or a new one with the old one given. */
export function set(pin: string, current?: string) {
  if (isSet()) attempt(() => matches(String(current ?? "")));
  write(String(pin ?? ""));
  return opened();
}
/** Forgot it: the OS login takes the PIN off, and Finance asks for a new one. */
export function reset(login: string) {
  const a = Buffer.from(String(login ?? "")), b = Buffer.from(config.auth.token);
  attempt(() => !config.auth.token || (a.length === b.length && timingSafeEqual(a, b)));
  rmSync(FILE, { force: true });
  sessions.clear();
  keep(true);
  return closed();
}
