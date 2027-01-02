// Messages (docs/MESSAGES.md): two owners, each on their own OS, talking privately from one OS to the other. Whatever
// crosses between the two OSes is sealed so only the other person's OS can open it (server/messages-crypto.ts): not
// whatever carries the public address, not anyone on the network. The owner's phone reaches their own OS over the phone
// line, which is sealed end to end already.
//
//   Linking   One owner makes an invite (where their OS answers, a one-time token, their card) and passes it on by hand.
//             The other pastes it: their OS knocks on this OS's door with the token, its card and its box key, signed
//             by that card's key. This owner says yes or no. From then on every call is signed by the card key this OS
//             pinned, and every answer by this OS's own: there's no key to copy. Both see twelve check words made from
//             both cards and read them to each other.
//   Carrying  The OS that made the invite is the host, the other the caller. The host answers its door
//             (/os/api/people/v1: link, send, inbox, ack); the caller keeps one held inbox request open per link and
//             sends with send. What the host has for the caller waits in a queue until the caller takes it.
//   Sealing   Every message is signed by its sender's card key and sealed to the receiver's current box key, which
//             changes every 7 days (its old private half is kept 30 days so a late message still opens).
//   Kinds     text, receipt (delivered, read, opened, watched), locked (a note for a password or key, opened on
//             purpose and then wiped), ask (choices, answered once), answer, control (a new box key, "removed you",
//             receipts on or off).
//
// Files: except for the private undo markers in data/messages-undo, everything is in one private folder, data/messages/ (700, files 600; server/private-store.ts follows no link and
// saves through a new file renamed into place). Only this module reads or writes it, and no file route of the OS opens
// anything in it (server/index.ts registers it with the private paths):
//   identity.json              this OS's card key (for good) and its box keys
//   links.json                 invites (their token's hash only), the people linked (their pinned card keys), the switch
//   thread-<link>.json         one person's messages (no locked note's value), oldest first; older ones roll into
//   thread-<link>.older-N.json once the live file passes 1,000 messages or 4 MiB (never dropped)
//   out-<link>.json            what's sealed and waiting for the other OS to take (only sealed envelopes: a locked
//                              note's value never sits here in a form this OS can read)
//   locked-<link>.json         locked notes that came in and still have opens left: the one lasting place their values
//                              are (a save passes through its .tmp- file and journal.json, both gone when it ends;
//                              a start takes away any .tmp- file a stop left, whatever its age)
// A change is worked out on copies, saved, and only then becomes what the OS answers with; a change that writes several
// files is all or none. A file that's there but can't be read is never written over: every call says so instead.
// Who sees it: the owner's own sign-in, and nobody else. No agent route, no MCP tool, not in search, handoffs or
// exports; a request carrying an Authorization header is refused, cookie or not.
import { statfsSync } from "node:fs";
import { ALBUM_BYTES, SLOT_BYTES, THUMB_BYTES, appendPart, canDecodeHeic, checkContainer, blob, thumb, digest, stillLine, thumbnail, thumbnailOf } from "./message-blobs.ts";
import type { Attachment, UndoRefusal, UndoView } from "../src/lib/messages.ts";
import { offensive, reasons, contactAddress } from "./message-words.ts";
import { phonePage } from "./message-phone-page.ts";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import { join } from "node:path";
import type { Agent } from "undici";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";
import { messageChanges } from "./message-changes.ts";
import { FILE_ONLY_NO_FILER } from "../src/lib/secret-card.ts";
import { keyIn } from "../src/lib/secret-shape.ts";
import { personOf } from "./people.ts";
import { type SendOutcome, type SendRefusal, isSendRefusal, refused } from "../src/lib/message-send.ts";
import { emojiOf } from "../src/lib/reactions.ts";
import * as features from "./features.ts";
import * as online from "./online.ts";
import { notify, tell } from "./notify.ts";
import { nap as napFor } from "./nap.ts";
import { privateStore } from "./private-store.ts";
import { blockedPublicIp, FenceError, fencedLookup, ownNetworkIp, remoteOrigin } from "./remote-fence.ts";
import { protectedConnection } from "./secure-page.ts";
import { every } from "./timers.ts";
import { youtubeId } from "./urls.ts";
import * as vault from "./vault.ts";
import * as mc from "./messages-crypto.ts";
import {
  DEFAULT_CHOICES, SECRET_CHOICES, INVITE_PREFIX, LIMITS, LOCKED_EXPIRY, NEEDS_HTTPS, linksIn,
  type ItemView, type LockedExpiry, type LockedState, type OutState, type Overview, type PersonState, type PersonView, type Thread, type Network, type JoinCode, type MessageShare,
} from "../src/lib/messages.ts";
import { isLocalHostname } from "../src/lib/project-collab.ts";

// ── limits and times ─────────────────────────────────────
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000, MiB = 1024 * 1024;
// a few limits can be made smaller in tests, never in an OS that runs for real
const forTest = (name: string) => (process.env.NODE_ENV === "test" && Number(process.env[name]) > 0 ? Number(process.env[name]) : 0);
const BOX_EVERY = 7 * DAY;        // a new box key
const BOX_KEEP = 30 * DAY;        // an old box key's private half, after it was replaced
const BOX_LIFE = BOX_EVERY + BOX_KEEP; // a box key's whole life: nothing is sealed to one older than this
const BOX_FRESH = 8 * DAY;        // a locked note is sealed only to a key made within this, and a first knock brings one
const MAX_AGE = 30 * DAY;         // a message older than this is refused
const FORGOTTEN_KEEP = 90 * DAY;  // what a host keeps of a forgotten link (its card key and id, to say it ended)
const FUTURE = DAY;               // nor one dated further ahead than this (a clock a little off is fine)
const INVITE_MS = DAY;            // an invite is good this long, once
const INVITES_OPEN = 20;          // invites not used yet, at once
const QUEUE_MAX = forTest("BWOS_MESSAGES_QUEUE_MAX") || 5000, QUEUE_BYTES = forTest("BWOS_MESSAGES_QUEUE_BYTES") || 52 * MiB; // waiting for the other OS, per link
const BODY_MAX = 44 * 1024;       // one message's body, written (its envelope stays under 64 KiB)
const BATCH = 32, BATCH_BYTES = MiB; // envelopes in one send
const INBOX_ITEMS = 100, INBOX_BYTES = 1.5 * MiB; // envelopes in one inbox answer
const ANSWER_MAX = 2 * MiB;       // what this OS reads back from another's door
const LIVE_MAX = forTest("BWOS_MESSAGES_LIVE_MAX") || 1000, LIVE_KEEP = Math.floor(LIVE_MAX * 3 / 4), LIVE_BYTES = 4 * MiB; // a thread file, before its oldest roll into a file of their own
const IN_HOURLY = forTest("BWOS_MESSAGES_IN_HOURLY") || 1800; // messages one link may bring in an hour, either way it's carried
const QUOTA = forTest("BWOS_MESSAGES_QUOTA") || 1024 * MiB;  // the whole folder: past it, nothing more comes in
const BODY_MS = forTest("BWOS_MESSAGES_BODY_MS") || 30_000;  // the longest a call's body may take to arrive, all of it
const READING_MAX = 32, READING_PER_ADDRESS = forTest("BWOS_MESSAGES_READING_PER_ADDRESS") || 4; // bodies coming in at once
const HOLD_S = 25;                // the longest a held inbox request waits
const REFUSED_MAX = 1000;         // places a caller couldn't open, kept until the host takes them
const WRONG_WINDOW = 15 * MIN, WRONG_MAX = 10, WRONG_DELAY_MS = 300; // wrong tokens and keys, per address
const TIMEOUT_MS = forTest("BWOS_MESSAGES_TIMEOUT_MS") || 15_000;
const RETRY_MAX_MS = forTest("BWOS_MESSAGES_RETRY_MS") || 60_000;
const LOOKUP_MS = forTest("BWOS_MESSAGES_LOOKUP_MS"); // (tests: an address check that takes its time, as a name's lookup can)
// whether the other OS can be reached right now (a person's `away`, for the screen): a caller's calls to the host failing
// this long, or a host without a knock from the caller this long (its held inbox comes back every 25 s or so)
const AWAY_MS = forTest("BWOS_MESSAGES_AWAY_MS") || 20_000;
const QUIET_MS = forTest("BWOS_MESSAGES_QUIET_MS") || 2 * MIN;
const UA = "bwos-messages/1";

export const DOOR = "/os/api/people/v1";
export const UNREADABLE = "Messages can't be read on your OS right now, so nothing was changed. Check it on the OS.";
export const UNSAVED = "Messages couldn't be saved on your OS just now, so nothing was changed. Try again in a moment.";
const NO_AGENTS = { error: "Messages are the owner's own. Agents can't read or send them." };
const TOO_MANY = "Too many wrong tries from here. Wait a while, then try again.";
const CANT_LINK = "Messages needs one of your two OSes to be reachable from the other. If neither can reach the other, you can't link yet.";

const bad = (msg: string, code = 400, extra?: Record<string, unknown>) => new ContentError(code, msg, extra);
class SendRefused extends ContentError {
  readonly reason: SendRefusal;
  constructor(reason: SendRefusal, message: string, code: number) {
    super(code, message);
    this.reason = reason;
  }
}
const sendBad = (reason: SendRefusal, msg: string, code: number) => new SendRefused(reason, msg, code);
const refusalOf = (e: unknown) => e instanceof SendRefused ? e.reason : undefined;
const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const posInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── text ─────────────────────────────────────────────────
// no NULs or other control characters (tabs and line breaks stay), none of the marks that turn text around on screen
const typed = (v: string) => v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "");
/** Text from another OS, or null when it isn't text of this shape (the message is then dropped, never shown). */
function textOf(v: unknown, max: number, o: { lines?: boolean; empty?: boolean } = {}): string | null {
  if (typeof v !== "string" || v.length > max * 2) return null;
  const t = o.lines ? typed(v).trim() : typed(v).replace(/\s+/g, " ").trim();
  if (t.length > max || (!t && !o.empty)) return null;
  return t;
}
/** Text the owner typed: one line, or several; too long is refused, never cut. */
function said(v: unknown, max: number, what: string, o: { lines?: boolean; optional?: boolean } = {}): string {
  if ((v === undefined || v === null || v === "") && o.optional) return "";
  if (typeof v !== "string") throw bad(`${what} must be text.`);
  const t = o.lines ? typed(v).trim() : typed(v).replace(/\s+/g, " ").trim();
  if (t.length > max) throw bad(`${what} can be up to ${max.toLocaleString("en-US")} characters.`, 413);
  if (!t && !o.optional) throw bad(`Fill in ${what.toLowerCase()}.`);
  return t;
}
/** A secret or a user name, kept exactly as given: never trimmed, cleaned or changed between what was typed, what's
 *  sealed, what the other side opens and what goes to the Vault. Refused (never changed to fit) when it can't be carried
 *  exactly: empty, too long, a NUL, half a character, or a line break where only one line goes. */
function exact(v: unknown, max: number, what: string, o: { optional?: boolean; oneLine?: boolean } = {}): string {
  if ((v === undefined || v === null || v === "") && o.optional) return "";
  if (typeof v !== "string") throw bad(`${what} must be text.`);
  if (!v.length) throw bad(`Fill in ${what.toLowerCase()}.`);
  if (v.length > max) throw bad(`${what} can be up to ${max.toLocaleString("en-US")} characters.`, 413);
  if (v.includes("\u0000")) throw bad(`${what} can't have a NUL character in it.`);
  if (!v.isWellFormed()) throw bad(`${what} has a broken character in it. Type it again.`);
  if (o.oneLine && /[\r\n\u2028\u2029]/.test(v)) throw bad(`${what} must be one line.`);
  return v;
}
/** The same rule for what another OS sent: the value exactly, or null (the message is dropped). */
function exactOf(v: unknown, max: number, o: { empty?: boolean; oneLine?: boolean } = {}): string | null {
  if (typeof v !== "string" || v.length > max || (!v.length && !o.empty) || v.includes("\u0000") || !v.isWellFormed()) return null;
  return o.oneLine && /[\r\n\u2028\u2029]/.test(v) ? null : v;
}
const webLink = (v: unknown) => {
  const u = typeof v === "string" && v.length <= LIMITS.url ? URL.parse(v.trim()) : null;
  return u && (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u.href : null;
};
const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim() ?? "";

// ── the store ────────────────────────────────────────────
/** The one folder everything of Messages is in. Private to this module (server/index.ts registers it as such). */
export const DIR = join(DATA, "messages");
// (tests only: BWOS_MESSAGES_CRASH_AT=locked-rename stops dead right before a locked note's file is renamed into place)
export const UNDO_DIR = join(DATA, "messages-undo");
const guards = privateStore(UNDO_DIR);
const disk = privateStore(DIR, process.env.NODE_ENV === "test" && process.env.BWOS_MESSAGES_CRASH_AT === "locked-rename"
  ? { beforeRename: (name) => { if (name.startsWith("locked-")) process.kill(process.pid, "SIGKILL"); } } : {});
const IDENTITY = "identity.json", LINKS = "links.json";
const threadName = (id: string) => `thread-${id}.json`, olderName = (id: string, n: number) => `thread-${id}.older-${n}.json`;
const outName = (id: string) => `out-${id}.json`, lockedName = (id: string) => `locked-${id}.json`;
const indexName = (id: string) => `thread-${id}.index.json`; // which archived page holds each message
const PREVIEWS = "previews.json"; // link previews the owner asked for (Show preview), kept only here

function rawOf(name: string): Buffer | null {
  recover();
  if (broken) throw bad(UNREADABLE, 503);
  try { return (name.startsWith("undo-") ? guards : disk).bytes(name); }
  catch (e: any) { console.error(`[messages] ${name} is there but can't be read (${e?.code ?? "not a plain file of the OS's own"}). Left as it is.`); throw bad(UNREADABLE, 503); }
}
// exactly UTF-8, nothing quietly replaced (and a byte-order mark kept, so JSON refuses it)
const STRICT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8Of = (b: Uint8Array): string | null => { try { return STRICT.decode(b); } catch { return null; } };
function readJson(name: string): unknown {
  const raw = rawOf(name);
  if (raw === null) return undefined;
  try { return JSON.parse(raw.toString("utf8")); }
  catch { console.error(`[messages] ${name} is there but isn't what Messages wrote. Left as it is.`); throw bad(UNREADABLE, 503); }
}
const bytesOf = (data: unknown) => Buffer.from(JSON.stringify(data), "utf8");
// Several files saved as one change, all or none, through a journal: every destination is checked readable first (a
// file that's there but can't be read is never written over); then everything the change writes goes into
// journal.json in one piece (written whole and renamed into place, so it's there entirely or not at all); then each
// file; then the journal goes. A start that finds a journal finishes that change before anything is read. If a file
// can't be written half way, the change is finished there and then if the disk lets it, or Messages says it can't be
// read until the next start finishes it: it never answers from a half-saved state.
const JOURNAL = "journal.json";
const JOURNALED = /^(undo-[a-f0-9]{64}|albums|identity|links|previews|media-[a-f0-9]{64}|sends-[A-Za-z0-9_-]{16,64}-[a-f0-9]{2}|(thread|out|locked)-[A-Za-z0-9_-]{16,64}(\.older-\d{1,9}|\.index)?)\.json$/;
let broken = false, recovered = false;
const CRASH_AFTER = forTest("BWOS_MESSAGES_CRASH_AFTER"); // tests only: stop dead after this many files of a change
const CRASH_AT = process.env.NODE_ENV === "test" ? process.env.BWOS_MESSAGES_CRASH_AT ?? "" : ""; // tests only: stop dead there
function applyWrites(writes: [string, unknown | null][], crash = false) {
  let n = 0;
  for (const [name, data] of writes) {
    const store = name.startsWith("undo-") ? guards : disk;
    if (data === null) { if (store.bytes(name) !== null) store.remove(name); }
    else store.write(name, bytesOf(data));
    if (crash && CRASH_AFTER && ++n >= CRASH_AFTER && n < writes.length) process.kill(process.pid, "SIGKILL");
  }
}
function commit(writes: [string, unknown | null][]) {
  if (broken) throw bad(UNREADABLE, 503);
  for (const [name] of writes) rawOf(name); // (throws, and nothing is written, when one can't be read)
  try { disk.write(JOURNAL, bytesOf({ v: 1, writes })); }
  catch (e: any) { console.error(`[messages] a save couldn't start (${e?.code ?? "error"}); nothing was changed.`); throw bad(UNSAVED, 503); }
  try { applyWrites(writes, true); }
  catch {
    try { applyWrites(writes); }
    catch (e: any) {
      broken = true;
      console.error(`[messages] a save stopped half way (${e?.code ?? "error"}); the next start finishes it. Until then nothing is read or written.`);
      throw bad(UNREADABLE, 503);
    }
  }
  if (CRASH_AT === "text-journal-cleanup" && writes.some(([name]) => name.startsWith("sends-")))
    process.kill(process.pid, "SIGKILL");
  try { disk.remove(JOURNAL); }
  catch { broken = true; console.error("[messages] a save was done but its journal couldn't be taken away; the next start does it."); }
}
/** A journal left by a change a stop cut off: that change is finished first, once, before anything is read. */
function recover() {
  if (recovered) return;
  recovered = true;
  recoverJournal();
  if (!broken) {
    try { restoreUndos(); }
    catch { broken = true; console.error("[messages] Could not reconcile removed messages."); }
  }
}
function recoverJournal() {
  // a save a stop cut off before its rename leaves its new file beside the name (a locked note's value, a journal):
  // gone now, whatever its age, before anything is read or saved (the journal, if it was whole, finishes that save)
  try { const n = disk.dropTemps(); if (n) console.error(`[messages] ${n} file${n === 1 ? "" : "s"} a stop left half saved taken away.`); }
  catch (e: any) { broken = true; console.error(`[messages] files a stop left half saved couldn't be taken away (${e?.code ?? "error"}). Left as they are.`); return; }
  let raw: Buffer | null = null, j: any = null;
  try { raw = disk.bytes(JOURNAL); } catch { broken = true; console.error("[messages] journal.json is there but can't be read. Left as it is."); return; }
  if (raw === null) return;
  try { j = JSON.parse(utf8Of(raw) ?? ""); } catch { j = null; }
  if (!obj(j) || j.v !== 1 || !Array.isArray(j.writes) || !j.writes.every((w: unknown) => Array.isArray(w) && w.length === 2 && typeof w[0] === "string" && JOURNALED.test(w[0]))) {
    broken = true;
    console.error("[messages] journal.json isn't what Messages wrote. Left as it is.");
    return;
  }
  // the same check a save makes before it writes: a file that's there but can't be read now is never written over (the
  // journal stays, and Messages says it can't be read until that file is put right)
  try { for (const [name] of j.writes) rawOf(name); }
  catch { broken = true; console.error("[messages] a save cut off before the last start can't be finished: a file it writes is there but can't be read. Left as it is."); return; }
  try { applyWrites(j.writes); disk.remove(JOURNAL); console.error("[messages] a save cut off before the last start was finished."); }
  catch (e: any) { broken = true; console.error(`[messages] a save cut off before the last start couldn't be finished (${e?.code ?? "error"}).`); }
}

// ── this OS's identity ───────────────────────────────────
type MyBox = mc.BoxKey & { priv: string; retiredAt?: number };
type Identity = { v: 1; sign: mc.KeyPair; boxes: MyBox[]; createdAt: number };
let ident: Identity | null = null;

function shapedIdentity(v: unknown): Identity {
  const ok = obj(v) && v.v === 1 && obj(v.sign) && typeof v.sign.pub === "string" && typeof v.sign.priv === "string" && Array.isArray(v.boxes) && v.boxes.length > 0
    && v.boxes.every((b: any) => obj(b) && mc.ID.test(b.id) && typeof b.pub === "string" && typeof b.priv === "string" && posInt(b.createdAt) && typeof b.sig === "string");
  if (!ok) { console.error("[messages] identity.json isn't what Messages wrote. Left as it is."); throw bad(UNREADABLE, 503); }
  return v as Identity;
}
const newBox = (sign: mc.KeyPair, now: number): MyBox => {
  const k = mc.boxPair();
  return { ...mc.signBox(sign, { id: mc.newId(12), pub: k.pub, createdAt: now }), priv: k.priv };
};
function identity(): Identity {
  if (ident) return ident;
  const v = readJson(IDENTITY);
  if (v !== undefined) return (ident = shapedIdentity(v));
  const now = Date.now(), sign = mc.signPair();
  const made: Identity = { v: 1, sign, boxes: [newBox(sign, now)], createdAt: now };
  commit([[IDENTITY, made]]);
  return (ident = made);
}
const hasIdentity = () => !!ident || readJson(IDENTITY) !== undefined;
const liveBox = (i: Identity) => i.boxes.filter((b) => !b.retiredAt).at(-1) ?? i.boxes.at(-1)!;
const publicBox = (b: MyBox): mc.BoxKey => ({ id: b.id, pub: b.pub, createdAt: b.createdAt, sig: b.sig });
const myBox = () => publicBox(liveBox(identity()));
const myFp = () => mc.fp(identity().sign.pub);
const ownerName = () => textOf(config.instance.owner, LIMITS.name) || "Owner";
let cardMade: mc.Card | null = null;
/** This OS's card: the owner's name, signed by this OS's card key (made again only when the name changes). */
const myCard = (name = profile().displayName || ownerName()): mc.Card => {
  const sign = identity().sign;
  if (!cardMade || cardMade.name !== name || cardMade.sign !== sign.pub) cardMade = mc.makeCard(sign, name);
  return cardMade;
};
// (a key's private half opens nothing past its whole life, whenever the sweep last ran)
const boxUsable = (b: MyBox, now: number) => now - b.createdAt < BOX_LIFE && (!b.retiredAt || now - b.retiredAt < BOX_KEEP);
function boxPriv(id: string): mc.KeyPair | null {
  const b = identity().boxes.find((x) => x.id === id);
  return b && boxUsable(b, Date.now()) ? { pub: b.pub, priv: b.priv } : null;
}
/** A new box key once the live one is 7 days old; old private halves go 30 days after they were replaced. A sweep that
 *  comes late (the OS was off) dates the replacement when it was due, so an old private half is never kept past its
 *  whole life. */
function rotate(now: number): boolean {
  if (!hasIdentity()) return false;
  const i = structuredClone(identity()), live = liveBox(i);
  let rotated = false;
  if (now - live.createdAt >= BOX_EVERY) { live.retiredAt = Math.min(now, live.createdAt + BOX_EVERY); i.boxes.push(newBox(i.sign, now)); rotated = true; }
  const kept = i.boxes.filter((b) => !b.retiredAt || now - b.retiredAt < BOX_KEEP);
  if (!rotated && kept.length === i.boxes.length) return false;
  i.boxes = kept;
  commit([[IDENTITY, i]]);
  ident = i;
  return rotated;
}

// ── a person's card ──────────────────────────────────────
/** A card as another OS (or an invite) gives it: exactly v, name, sign and sig, the name signed by the card's own key,
 *  and already one plain line (a name that would need cleaning was never made by an honest OS). An empty name shows as
 *  "Someone". */
function cardOf(v: unknown): mc.Card | null {
  const c = mc.cardOf(v);
  if (!c || textOf(c.name, LIMITS.name, { empty: true }) !== c.name) return null;
  return c.name ? c : { ...c, name: "Someone" };
}

// ── links ────────────────────────────────────────────────
type Invite = { id: string; hash: string; url: string; createdAt: number; expiresAt: number; usedAt?: number; link?: string; sign?: string };
type Link = {
  coverPictures?: boolean;
  albums?: boolean; advertised?: boolean;
  undo?: boolean; advertisedUndo?: boolean; undoRevision?: number;
  reacts?: boolean; advertisedReacts?: boolean; // their OS takes reactions, and has been told that this one does
  reactRevision?: number; // goes up with every reaction in the chat: a phone reads its older pages again
  pendingUndo?: Record<string, Retry | number>; undoIds?: string[];
  unseenUndo?: Record<string, number>;
  nickname?: string; handle?:string; pendingDecision?:"active"|"closed";
  id: string; role: "host" | "caller"; state: PersonState;
  name: string; sign: string; fp: string; boxes: mc.BoxKey[];
  checked: boolean; checkedAt?: number;
  host?: string;     // a caller's: where the host answers
  mismatch?: { sign: string; name: string; at: number }; // a caller's: an answer signed by another card than the pinned one
  n: number;         // this OS's counter for what it sends on this link
  theirReceipts: boolean;
  cursor: number;    // a caller's: the place taken up to in the host's queue `q`
  q?: string;        // a caller's: the identity of the host's queue that place is in
  refused?: { seq: number; why: string }[]; // a caller's: places it couldn't open, said to the host until a signed answer takes them
  tell?: boolean;    // a caller's: its removal still has to reach the host (tried by the carry loop until it does)
  forgotten?: boolean; // forgotten by its owner: a caller's kept only until its removal is told; a host's (its card key and
                       // id only) kept FORGOTTEN_KEEP, so the door can still tell the caller, signed, that it ended
  local?: boolean;   // a caller's: the owner said yes to an invite on their own network (else its calls go to public addresses only)
  ctlN?: number;     // the counter of the last control applied (receipts on or off, a removal): an older one changes nothing
  boxN?: number;     // the counter their newest box key came with: a box key with an older one changes nothing, whatever
                     // its own time says (a box key moves only this, so a control sealed before it still counts after it)
  removeN?: number;  // a caller's: the counter its removal is told with
  mark?: number;     // where this thread stood when this OS started, kept until the other OS's next call shows where things
                     // stand (the earliest start's, if it restarts first): if this OS turns out to have come back from an
                     // older copy of its data, the gap line goes there, before anything written since
  createdAt: number; acceptedAt?: number; endedAt?: number; lastHeard?: number;
};
// vaultMarks: saves to the Vault that are done whose mark is still to be taken out of the agent's .env
type BlockedPerson = { identity: string; name: string; handle?: string; at: number; pending?: string };
type Links = { blocked?: BlockedPerson[]; erase?: { handle: string; origin: string }; siteYes?: string; revoking?:Grant[]; network?:Profile; v: 1; invites: Invite[]; links: Link[]; settings: Overview["settings"]; dropped: number; vaultMarks?: { profile: string; op: string }[] };
let linksCache: Links | null = null;
function loadLinks(): Links {
  if (broken) throw bad(UNREADABLE, 503);
  if (linksCache) return linksCache;
  const v = readJson(LINKS);
  if (v === undefined) return (linksCache = { v: 1, invites: [], links: [], settings: { receipts: true }, dropped: 0 });
  if (!obj(v) || v.v !== 1 || !Array.isArray(v.invites) || !Array.isArray(v.links) || !obj(v.settings)) {
    console.error("[messages] links.json isn't what Messages wrote. Left as it is.");
    throw bad(UNREADABLE, 503);
  }
  return (linksCache = v as Links);
}
const ENDED: PersonState[] = ["refused", "removed", "ended", "keyChanged"];
const live = (l: Link) => !ENDED.includes(l.state);

// ── a thread, its queue, its locked notes ────────────────
type Item = {
  shown?: true;
  quiet?: true; // Seen on a screen while it was covered: read here, and not yet told to the person who sent it.
  seq: number; id: string; dir: "in" | "out"; at: number; got: number; kind: "text" | "locked" | "ask" | "answer" | "share";
  undo?: Removal;
  operation?: { key: string; input: string };
  react?: { mine?: string; theirs?: string; n?: number; at?: number; told?: true }; // (n, at: their counter and clock when they last changed theirs; told: the owner has had its one notice)
  album?: Slot[];
  albumTag?: string; // Original sealed list, independent of local preview support.
  share?:MessageShare;code?:string;grant?:Grant;
  text?: string;
  locked?: { label: string; opens: 1 | 3; opensLeft: number; expiresAt: number; state: LockedState; openedAt: number[]; saved?: { profile: string; name: string; at: number }[]; for?: string; filed?: { name: string; at: number } };
  ask?: { title: string; detail: string; choices: string[]; want?: "secret"; answer: { choice: string; line: string; at: number; note?: string } | null }; // (note: the locked note that answered it)
  answer?: { ask: string; title: string; choice: string; line: string };
  out?: { state: OutState; why?: string; waiting?: boolean; sentAt?: number; deliveredAt?: number; readAt?: number; openedAt?: number; watchedAt?: number };
  mine?: { readAt?: number; openedAt?: number; watchedAt?: number };
};
type Older = { n: number; first: number; last: number; count: number };
/** A gap: some messages are missing here because one of the two OSes went back to an older copy of its data (`mine`:
 *  this OS; `theirs`: the other). `after`: the place in this thread it sits after (the last message this thread had when
 *  it was noticed, 0 for none); `at`: when it was noticed. */
type Gap = { at: number; after: number; who: "mine" | "theirs" };
// held: some message here was seen covered, and the person who sent it hasn't been told it was read (Item.quiet).
type Book = { v: 1; next: number; read: number; items: Item[]; older: Older[]; seen: Record<string, number>; gaps?: Gap[]; held?: true };
/** One message waiting for the other OS. `env` is it sealed; a message that waits for their OS to come back with a fresh box
 *  key has `fields` instead (never a locked note: its value is never kept here), and is sealed the moment one comes. */
type OutItem = { target?: string; urgent?: boolean; seq: number; env?: mc.Envelope; fields?: Record<string, unknown>; msg: string; kind: string; bytes: number; expiresAt?: number };
// A host's queue for its caller. q: its identity, made with it and made anew when this OS finds it came back from an
// older copy of its data (a place counts only in the queue it was taken in); high: the last place handed over in it
// (everything up to there was, from the start of the queue: the host serves from its own place, never the caller's);
// floor: the last place the caller said it has (and when); back: the floor at which this OS last noted the caller came
// back from an older copy of its own data (so that's said once).
type Out = { v: 1; next: number; bytes: number; items: OutItem[]; q?: string; high?: number; floor?: number; floorAt?: number; back?: number };
type LockedNote = { username: string; secret: string; url: string; note: string; opensLeft: number; expiresAt: number };
// handoff: a Save to Vault claimed and not finished yet (the note keeps its value and its opens until it is; nothing
// else may open it meanwhile, and a stop in between is finished by the sweep). op: the save's id, written into the
// agent's .env with the value (so a stop after the write is never written again); before: that key in the .env when the
// save was claimed (a save not written yet is let go when the key changed meanwhile, never written over it)
type Handoff = { profile: string; name: string; at: number; op?: string; before?: string };
// filing: a save to the password manager that's going (fileLocked). While it is, nothing else may open the note, and it
// isn't wiped; one a stop cut off is settled by what the secret card's own store says became of it (settleFilings).
type Locked = { v: 1; notes: Record<string, LockedNote>; handoff?: Record<string, Handoff>; filing?: Record<string, { at: number }> };

const indexes = new Map<string, ArchiveIndex>();
const books = new Map<string, Book>(), outs = new Map<string, Out>();
const marked = new Set<string>(); // threads this start has noted where they stood (Link.mark)
function loadBook(id: string): Book {
  const have = books.get(id);
  if (have) return have;
  const v = readJson(threadName(id));
  if (v === undefined) return { v: 1, next: 1, read: 0, items: [], older: [], seen: {} };
  if (!obj(v) || v.v !== 1 || !Array.isArray(v.items) || !obj(v.seen) || !posInt(v.next)) { console.error(`[messages] ${threadName(id)} isn't what Messages wrote. Left as it is.`); throw bad(UNREADABLE, 503); }
  books.set(id, v as Book);
  return v as Book;
}
function loadOut(id: string): Out {
  const have = outs.get(id);
  if (have) return have;
  const v = readJson(outName(id));
  if (v === undefined) return { v: 1, next: 1, bytes: 0, items: [] };
  if (!obj(v) || v.v !== 1 || !Array.isArray(v.items)) { console.error(`[messages] ${outName(id)} isn't what Messages wrote. Left as it is.`); throw bad(UNREADABLE, 503); }
  // Pre-Undo uploads queued the parts and then their share in a single
  // transaction. Any unacknowledged suffix still has consecutive positions.
  // Recover the target before an urgent control can move those positions.
  for (let n = v.items.length - 2; n >= 0; n--) {
    const part = v.items[n], next = v.items[n + 1];
    if (part.kind !== "media" || part.target || part.seq + 1 !== next.seq) continue;
    if (next.kind === "share") part.target = next.msg;
    else if (next.kind === "media" && next.target) part.target = next.target;
  }
  outs.set(id, v as Out);
  return v as Out;
}
// (locked notes are read from disk every time: their values are kept in memory only while a call uses them)
function loadLocked(id: string): Locked {
  const v = readJson(lockedName(id));
  if (v === undefined) return { v: 1, notes: {} };
  if (!obj(v) || v.v !== 1 || !obj(v.notes)) { console.error(`[messages] ${lockedName(id)} isn't what Messages wrote. Left as it is.`); throw bad(UNREADABLE, 503); }
  return v as Locked;
}
function olderItems(id: string, n: number): Item[] {
  const v = readJson(olderName(id, n));
  if (!obj(v) || !Array.isArray(v.items)) { console.error(`[messages] ${olderName(id, n)} is missing or isn't what Messages wrote.`); throw bad(UNREADABLE, 503); }
  return v.items as Item[];
}

// ── one change ───────────────────────────────────────────
/** Copies of what a change touches; saved together when it's done, and only then what the OS answers with. */
class Tx {
  links = structuredClone(loadLinks());
  books = new Map<string, Book>();
  outs = new Map<string, Out>();
  locks = new Map<string, Locked>();
  files = new Map<string, unknown | null>(); // anything else: a file of older messages written, a file taken away
  was = new Map<string, string>(); // each file as it was when this change first looked at it (only a changed one is saved)
  after: (() => void)[] = [];
  released = new Set<string>(); // private blobs removed after this commit
  memo = new Map<string, unknown>(); // files read during the change, kept as read (an archive index), never written for it
  constructor() { this.was.set(LINKS, JSON.stringify(this.links)); }
  private got<T>(name: string, from: () => T) { const v = from(); this.was.set(name, JSON.stringify(v)); return structuredClone(v); }
  link(id: string) { return this.links.links.find((l) => l.id === id); }
  book(id: string) {
    let b = this.books.get(id);
    if (b) return b;
    this.books.set(id, (b = this.got(threadName(id), () => loadBook(id))));
    // the first time this start touches a thread: where it stands now, before anything new goes in (see Link.mark)
    if (!marked.has(id)) {
      const l = this.link(id);
      if (l && l.mark === undefined) l.mark = b.next - 1;
      this.after.push(() => marked.add(id));
    }
    return b;
  }
  out(id: string) { let o = this.outs.get(id); if (!o) this.outs.set(id, (o = this.got(outName(id), () => loadOut(id)))); return o; }
  locked(id: string) { let l = this.locks.get(id); if (!l) this.locks.set(id, (l = this.got(lockedName(id), () => loadLocked(id)))); return l; }
  /** Saved only when it changed (a locked note's file, its queue: taken away once there's nothing in it). */
  put(writes: [string, unknown | null][], name: string, data: unknown | null) {
    if (data === null ? this.was.get(name) === undefined || !rawExists(name) : JSON.stringify(data) === this.was.get(name)) return;
    writes.push([name, data]);
  }
}
const rawExists = (name: string) => rawOf(name) !== null;
function change<T>(fn: (t: Tx) => T, checkQuota = false): T {
  const t = new Tx();
  const value = fn(t);
  const writes: [string, unknown | null][] = [];
  // a locked note's value goes first, so a wipe is saved before anything says it happened
  for (const [id, l] of t.locks) t.put(writes, lockedName(id), Object.keys(l.notes).length ? l : null);
  // (a queue keeps its file, and its count, once it has sent anything: the other OS asks by place in it)
  for (const [id, o] of t.outs) t.put(writes, outName(id), o.items.length || o.next > 1 || o.q ? o : null);
  for (const [id, b] of t.books) { roll(t, id, b); t.put(writes, threadName(id), b); }
  for (const [name, data] of t.files) {
    if (data !== null && t.was.has(name) && JSON.stringify(data) === t.was.get(name)) continue;
    writes.push([name, data]);
  }
  t.put(writes, LINKS, t.links);
  if (writes.length) {
    if (checkQuota) {
      // The journal is temporary. Count the final size of every destination, including archives and receipts.
      const growth = writes.reduce((sum, [name, data]) =>
        sum + (data === null ? 0 : bytesOf(data).length) - (name.startsWith("undo-") ? guards : disk).size(name), 0);
      let released = 0;
      for (const name of t.released) released += disk.size(name);
      if (growth > released && reservedUse() + growth - released > QUOTA) throw sendBad("storage", "There isn’t enough room in Messages.", 507);
    }
    commit(writes);
  }
  for (const [name, data] of writes) if (name.endsWith(".index.json")) {
    if (data) indexes.set(name, data as ArchiveIndex);
    else indexes.delete(name);
  }
  linksCache = t.links;
  for (const [id, b] of t.books) books.set(id, b);
  for (const [id, o] of t.outs) outs.set(id, o);
  for (const name of t.files.keys()) if (t.files.get(name) === null) { const m = /^thread-(.+)\.json$/.exec(name); if (m) books.delete(m[1]); }
  for (const f of t.after) { try { f(); } catch (e: any) { console.error(`[messages] after a change: ${e?.message ?? e}`); } }
  return value;
}
/** A thread file past 1,000 messages or 4 MiB: its oldest move to a file of their own (never dropped). */
function roll(t: Tx, id: string, b: Book) {
  if (b.items.length <= LIVE_MAX && bytesOf(b).length <= LIVE_BYTES) return;
  let keep = Math.min(LIVE_KEEP, b.items.length - 1);
  while (keep > 1 && bytesOf(b.items.slice(-keep)).length > LIVE_BYTES / 2) keep = Math.floor(keep / 2);
  const moving = b.items.slice(0, b.items.length - keep);
  const at = { ...archiveIndex(t, id, b) }; // (as it is before this page, made from the pages if it's missing)
  const n = (b.older.at(-1)?.n ?? 0) + 1;
  t.files.set(olderName(id, n), { v: 1, link: id, n, items: moving });
  b.older.push({ n, first: moving[0].seq, last: moving.at(-1)!.seq, count: moving.length });
  b.items = b.items.slice(-keep);
  for (const i of moving) at[i.id] = n;
  t.files.set(indexName(id), { v: 1, pages: b.older.length, at });
}
type ArchiveIndex = { v: 1; pages: number; at: Record<string, number> };
/** Which archived page holds each message, kept beside the thread and written whenever a page is made, so a receipt that
 *  names up to 500 messages reads at most the pages that hold them, never every page there is. Made from the pages
 *  once when it's missing or doesn't cover them all (a thread from before it existed). */
function archiveIndex(t: Tx, id: string, b: Book): Record<string, number> {
  if (!b.older.length) return {};
  const name = indexName(id);
  const have = (t.files.get(name) ?? indexes.get(name) ?? readJson(name)) as ArchiveIndex | undefined;
  if (obj(have) && obj(have.at) && have.pages === b.older.length) { if (!t.files.has(name)) indexes.set(name, have); return have.at; }
  const at: Record<string, number> = {};
  for (const o of b.older) {
    for (const i of archivePage(t, id, o.n).items) at[i.id] = o.n;
  }
  // Missing indexes are reconstructible. A lookup alone needn't journal a repair.
  indexes.set(name, { v: 1, pages: b.older.length, at });
  return at;
}

// ── notices and the live stream ──────────────────────────
const personUrl = (id: string) => `/?view=messages&person=${encodeURIComponent(id)}`;
/** A notice for the owner: who, and what kind of thing ("New message from Sam"), never a word of what it says. The notices'
 *  database sits outside this folder, a phone shows a notice on its lock screen, and a typed password can slip past any
 *  pattern that looks for one, so a message's text, a locked note's label, an ask's question and an answer stay here. */
function noticeAfter(t: Tx, link: Link, key: string, title: string, body = "") {
  // the owner's alone (a person's name is theirs): never a viewer's list, count or stream, nor a request with a key
  t.after.push(() => { notify({ category: "messages", owner: "signed", key: `messages:${link.id}:${key}`, url: personUrl(link.id), title, body }); });
}
let mailboxRevision = 0;
const changed = (id: string | null) => {
  const revision = ++mailboxRevision;
  try { tell(() => true, "messages", { person: id }, "signed"); }
  catch { console.error("[messages] A browser change notice could not be sent."); }
  for (const listener of messageChanges.rawListeners("changed")) {
    try { listener.call(messageChanges, revision, id); }
    catch { console.error("[messages] A change listener could not be notified."); }
  }
};

// ── sending one message ──────────────────────────────────
const OWNER_KINDS = new Set(["text", "locked", "ask", "answer", "share"]);
/** Seal one message for a link and put it in the queue for the other OS. Null (quiet) when the queue is full and it
 *  isn't the owner's own message (a receipt, a control message): those are worth nothing late. */
function queue(t: Tx, link: Link, kind: string, fields: Record<string, unknown>, now: number, o: { quiet?: boolean; expiresAt?: number; id?: string } = {}): { id: string; waiting?: true } | null {
  const advertise = link.handle && kind === "control" && fields.what === "receipts";
  if (advertise) fields = { ...fields, albums: 1, undo: 1, reacts: 1 };
  const urgent = kind === "control" && (fields.what === "undo" || fields.what === "applied");
  const limit = QUEUE_BYTES + (urgent ? 256 * 1024 : 0);
  const box = link.boxes.at(-1);
  if (!box) { if (o.quiet) return null; throw sendBad("destination", `There's no key to seal it for ${link.name} yet. Try again in a moment.`, 409); }
  const out = t.out(link.id);
  if (out.items.length >= QUEUE_MAX + (urgent ? 128 : 0) || out.bytes >= limit) {
    if (o.quiet) return null;
    throw sendBad("queue", `Not sent: ${link.name}'s OS hasn't picked up messages for a while, so there's no room to hold more here. Nothing was sent.`, 507);
  }
  // their newest key is past its life (their OS hasn't been heard from in over a month): nothing is sealed to it. The
  // message waits as it is (it's in this thread already), and anything after it waits behind it, so the order holds; it's
  // sealed the moment their OS comes back with a new key. A receipt or a control message isn't worth keeping that long.
  const waits = !boxAlive(box, now) || out.items.some((x) => !x.env);
  if (waits && ((o.quiet && !urgent) || kind === "locked")) { if (o.quiet) return null; throw bad(WAIT_LOCKED, 409, { waiting: true }); }
  // (when it waits: only measured, sealed for a throwaway key of the same size, never for their key that's past its life)
  const env = sealOne(link, kind, fields, now, { dryRun: true, id: o.id, ...(waits && { to: { id: mc.newId(12), pub: mc.boxPair().pub } }) });
  const id = env.id, bytes = bytesOf(env).length;
  if (out.bytes + bytes > limit) {
    if (o.quiet) return null;
    throw sendBad("queue", `Not sent: ${link.name}'s OS hasn't picked up messages for a while, so there's no room to hold more here. Nothing was sent.`, 507);
  }
  if (advertise) link.advertised = link.advertisedUndo = link.advertisedReacts = true;
  const extra = { ...(o.expiresAt && { expiresAt: o.expiresAt }),
    ...(kind === "media" || urgent ? { target: String(fields.msg) } : {}), ...(urgent && { urgent }) };
  if (waits) {
    out.items.push({ seq: out.next++, fields, msg: id, kind, bytes, ...extra });
    out.bytes += bytes;
    return { id, waiting: true };
  }
  link.n += 1;
  out.items.push({ seq: out.next++, env, msg: id, kind, bytes, ...extra });
  out.bytes += bytes;
  if (urgent) {
    // Only permute places never exposed to a cumulative host ack. A caller
    // and relay settle by envelope id. Never move a handed host position.
    let at = out.items.length - 1;
    while (at && !out.items[at - 1].urgent && out.items[at - 1].seq > (out.high ?? 0)) {
      const prev = out.items[at - 1], next = out.items[at];
      [prev.seq, next.seq] = [next.seq, prev.seq];
      out.items[at--] = prev;
      out.items[at] = next;
    }
  }
  t.after.push(() => { wake(link.id); kick(link.id); });
  return { id };
}
// A box key is fresh enough for a locked note when it was made in the last 8 days (each OS makes a new one every 7, and
// says so on every call), and alive for anything while it's within its 37 days (after that its private half is gone).
// Its time is the one its owner signed into it. Neither may be dated more than a call's clock difference ahead.
const boxFresh = (b: mc.BoxKey, now: number) => b.createdAt >= now - BOX_FRESH && b.createdAt <= now + SKEW;
const boxAlive = (b: mc.BoxKey, now: number) => b.createdAt >= now - BOX_LIFE;
const WAIT_LOCKED = "Waiting for their OS to come back. A locked note is only sealed for a key their OS gave in the last 8 days, and the newest one is older. Try again once their OS is back.";
/** Their OS came back with a new box key: what waited for one is sealed for it, in order, and goes. */
function sealWaiting(t: Tx, link: Link, now: number) {
  const box = link.boxes.at(-1), out = t.out(link.id);
  if (!box || !boxAlive(box, now) || !out.items.some((x) => !x.env)) return;
  for (const x of out.items) {
    if (x.env || !x.fields) continue;
    if (x.urgent) x.msg = undoEnvelopeId(link, x.fields, box.id);
    x.env = sealOne(link, x.kind, x.fields, now, { id: x.msg }); // (counted on the link now, in the order they waited)
    delete x.fields;
    const size = bytesOf(x.env).length;
    out.bytes += size - x.bytes; x.bytes = size;
    const it = OWNER_KINDS.has(x.kind) ? itemOf(t, link, x.msg, (i) => i.dir === "out") : null;
    if (it?.out?.waiting) { const { waiting: _, ...rest } = it.out; it.out = rest; }
  }
  t.after.push(() => { wake(link.id); kick(link.id); changed(link.id); });
}
/** One message sealed for a link's newest box key (signed by this OS's card key, numbered with the link's counter).
 *  Counts it on the link unless `dryRun` (queue() counts it itself, once it's sure it goes). */
function sealOne(link: Link, kind: string, fields: Record<string, unknown>, now: number, o: { dryRun?: boolean; id?: string; to?: { id: string; pub: string } } = {}): mc.Envelope {
  const box = o.dryRun && o.to ? o.to : link.boxes.at(-1);
  if (!box) throw sendBad("destination", `There's no key to seal it for ${link.name} yet. Try again in a moment.`, 409);
  const id = o.id ?? mc.newId();
  const body = bytesOf({ v: 1, id, link: link.id, from: myFp(), to: link.fp, n: link.n + 1, at: now, kind, ...fields });
  if (body.length > BODY_MAX) throw sendBad("text-length", "That's too long to send in one message.", 413);
  const env = mc.seal({ id, link: link.id, body, sign: identity().sign, to: box });
  // measured as it will cross (the other OS takes none over ENVELOPE_MAX): refused here, never sent to be refused there
  if (envBytes(env) > mc.ENVELOPE_MAX) throw sendBad("text-length", "That's too long to send in one message.", 413);
  if (!o.dryRun) link.n += 1;
  return env;
}
function addItem(t: Tx, link: Link, item: Omit<Item, "seq" | "got">): Item {
  const b = t.book(link.id), made = { seq: b.next++, got: Date.now(), ...item } as Item;
  b.items.push(made);
  if (made.dir === "out" && undoKind(made)) t.after.unshift(() => rememberQueued(link.id, made.id));
  t.after.push(() => changed(link.id));
  return made;
}
const receipt = (t: Tx, link: Link, what: "delivered" | "read" | "opened" | "watched", ids: string[], now: number) => {
  for (let i = 0; i < ids.length; i += 500) queue(t, link, "receipt", { what, ids: ids.slice(i, i + 500) }, now, { quiet: true });
};

const RECEIPT_PAGES = 4;
/** The file of older messages an item is in, by the index (null: the live file, or none). */
function pageOf(t: Tx, link: Link, msg: string): string | null {
  const b = t.book(link.id);
  if (b.items.some((i) => i.id === msg)) return null;
  const idx = archiveIndex(t, link.id, b);
  return Object.hasOwn(idx, msg) ? olderName(link.id, idx[msg]) : null;
}
function archivePage(t: Tx, id: string, page: number) {
  const name = olderName(id, page);
  const saved = (t.files.get(name) ?? t.memo.get(name)) as { items: Item[] } | undefined;
  if (saved) return saved;
  const file = readJson(name);
  if (!obj(file) || !Array.isArray(file.items)) { console.error(`[messages] ${name} is missing or isn't what Messages wrote.`); throw bad(UNREADABLE, 503); }
  t.was.set(name, JSON.stringify(file));
  t.memo.set(name, file);
  return file as { items: Item[] };
}
/** Where an item is: the live file, or a file of older ones (loaded into the change, written back when changed). */
function itemOf(t: Tx, link: Link, msg: string, ok: (i: Item) => boolean, skipPages?: ReadonlySet<number>): Item | null {
  const b = t.book(link.id);
  const here = b.items.find((i) => i.id === msg && ok(i));
  if (here) return here;
  // an archived one: only the page the index says holds it is read (a message this OS never had reads nothing)
  const idx = archiveIndex(t, link.id, b);
  if (!Object.hasOwn(idx, msg) || skipPages?.has(idx[msg])) return null;
  const name = olderName(link.id, idx[msg]);
  const file = archivePage(t, link.id, idx[msg]);
  const found = file.items.find((i) => i.id === msg && ok(i));
  if (found) { t.files.set(name, file); return found; }
  return null;
}

// ── a message that came in ───────────────────────────────
/** Why a message couldn't be taken, as the two OSes say it to each other: box (sealed to a key this OS no longer has),
 *  open (it doesn't open), signature (not the sender's), shape (not a message this OS reads), stale (too old or too new),
 *  link (not for this link). Only a reason class, never what the message said. */
type Why = "box" | "open" | "signature" | "shape" | "stale" | "link";
const WHYS = new Set<string>(["box", "open", "signature", "shape", "stale", "link"]);
type Got = { got: "ok" | "dup" | "dropped"; why?: Why };
const drop = (t: Tx, why: Why): Got => { t.links.dropped = (t.links.dropped ?? 0) + 1; return { got: "dropped", why }; };
/** What the sender's screen says about a message the other OS couldn't take. */
const undelivered = (why: unknown) => why === "box" ? "Couldn't be delivered. Their OS no longer has the key it was sealed for."
  : why === "stale" ? "Couldn't be delivered. Their OS was away too long." : "Couldn't be delivered. Their OS couldn't read it.";
/** Open, check and keep what one envelope says. Whatever fails is dropped and counted, never shown; why is said back. */
function receive(t: Tx, link: Link, env: mc.Envelope, now: number, delivered: string[]): Got {
  if (link.state !== "active" || env.link !== link.id) return drop(t, "link");
  let m: any;
  try {
    const body = utf8Of(mc.open(env, boxPriv, link.sign).body);
    if (body === null) return drop(t, "shape");
    try { m = JSON.parse(body); } catch { return drop(t, "shape"); }
  } catch (e) { return drop(t, e instanceof mc.SealError && (e.why === "box" || e.why === "signature") ? e.why : "open"); }
  if (!obj(m) || m.v !== 1 || m.id !== env.id || m.link !== env.link || m.from !== link.fp || m.to !== myFp()
    || !posInt(m.n) || !posInt(m.at) || typeof m.kind !== "string") return drop(t, "shape");
  if (m.at < now - MAX_AGE || m.at > now + FUTURE) return drop(t, "stale");
  const book = t.book(link.id);
  // Controls have their own durable idempotency check. A retried request
  // can replace a lost application answer even after carrier acknowledgment.
  if (m.kind === "control" && (m.what === "undo" || m.what === "applied"))
    return takeUndo(t, link, m, now) ? { got: "ok" } : drop(t, "shape");
  if (Object.hasOwn(book.seen, m.id)) return { got: "dup" };
  if (OWNER_KINDS.has(m.kind) && itemOf(t, link, m.id, () => true)) return { got: "dup" };
  if (!take(t, link, m, now)) return drop(t, "shape");
  book.seen[m.id] = m.at;
  link.lastHeard = now;
  if (OWNER_KINDS.has(m.kind)) delivered.push(m.id);
  return { got: "ok" };
}
/** One message's kind, checked and kept. False: it isn't one of these, as this OS reads them. */
function take(t: Tx, link: Link, m: Record<string, any>, now: number): boolean {
  const base = { id: m.id as string, dir: "in" as const, at: m.at as number };
  switch (m.kind) {
    case "media": return takePart(t,link,m);
    case "share": return takeShare(t,link,m,now);
    case "project": return takeDecision(t,link,m);
    case "text": {
      const text = textOf(m.text, LIMITS.text, { lines: true });
      if (posInt(m.sent) && m.sent >= now - MAX_AGE && m.sent <= m.at) base.at = m.sent;
      if (!text) return false;
      addItem(t, link, { ...base, kind: "text", text });
      noticeAfter(t, link, m.id, `New message from ${link.name}`);
      return true;
    }
    case "locked": {
      const label = textOf(m.label, LIMITS.label), secret = exactOf(m.secret, LIMITS.secret);
      const username = m.username === undefined ? "" : exactOf(m.username, LIMITS.username, { empty: true, oneLine: true });
      const note = m.note === undefined ? "" : textOf(m.note, LIMITS.note, { lines: true, empty: true });
      const url = m.url === undefined || m.url === "" ? "" : webLink(m.url);
      if (!label || !secret || username === null || note === null || url === null || (m.opens !== 1 && m.opens !== 3)) return false;
      if (!posInt(m.expiresAt) || m.expiresAt <= m.at || m.expiresAt > m.at + LOCKED_EXPIRY["7d"] + MIN) return false;
      const gone = m.expiresAt <= now; // it came in after its time: kept as expired, its value never written here
      if (!gone) t.locked(link.id).notes[m.id] = { username, secret, url, note, opensLeft: m.opens, expiresAt: m.expiresAt };
      // the key or password this owner asked for: only an ask of this owner's own, on this link, that wanted one and is
      // still open (or was only promised a note, by an older OS), and only a note that can still be opened. Anything else in
      // `for` is let go, and the note stands as any other: an answer once given is never changed from the other side
      const asked = !gone && typeof m.for === "string" && mc.ID.test(m.for) ? itemOf(t, link, m.for, (i) => i.dir === "out" && i.kind === "ask" && i.ask?.want === "secret" && (!i.ask.answer || (i.ask.answer.choice === SECRET_CHOICES[0] && !i.ask.answer.note))) : null;
      if (asked?.ask) asked.ask.answer = { choice: SECRET_CHOICES[0], line: asked.ask.answer?.line ?? "", at: m.at, note: m.id };
      addItem(t, link, { ...base, kind: "locked", locked: { label, opens: m.opens, opensLeft: gone ? 0 : m.opens, expiresAt: m.expiresAt, state: gone ? "expired" : "sealed", openedAt: [], ...(asked && { for: m.for }) } });
      noticeAfter(t, link, m.id, asked ? `${link.name} sent what you asked for` : `${link.name} sent a locked note`);
      return true;
    }
    case "ask": {
      const title = textOf(m.title, LIMITS.askTitle), detail = m.detail === undefined ? "" : textOf(m.detail, LIMITS.askDetail, { lines: true, empty: true });
      const choices = Array.isArray(m.choices) && m.choices.length >= 2 && m.choices.length <= LIMITS.choices ? m.choices.map((c: unknown) => textOf(c, LIMITS.choice)) : null;
      if (!title || detail === null || !choices || choices.some((c: string | null) => !c) || new Set(choices).size !== choices.length) return false;
      // (a `want` this OS doesn't know, or other choices than a secret's own two: an ordinary ask)
      const want = m.want === "secret" && choices.length === 2 && choices.every((c, i) => c === SECRET_CHOICES[i]);
      addItem(t, link, { ...base, kind: "ask", ask: { title, detail, choices: choices as string[], ...(want && { want: "secret" as const }), answer: null } });
      noticeAfter(t, link, m.id, want ? `${link.name} is asking for a key or password` : `${link.name} is asking for an OK`);
      return true;
    }
    case "answer": {
      if (typeof m.ask !== "string" || !mc.ID.test(m.ask)) return false;
      const ask = itemOf(t, link, m.ask, (i) => i.dir === "out" && i.kind === "ask");
      const choice = textOf(m.choice, LIMITS.choice), line = m.line === undefined ? "" : textOf(m.line, LIMITS.answerLine, { empty: true });
      if (!ask?.ask || !choice || line === null || !ask.ask.choices.includes(choice)) return false;
      if (ask.ask.answer) return true; // answered once; a second answer changes nothing
      ask.ask.answer = { choice, line, at: m.at };
      addItem(t, link, { ...base, kind: "answer", answer: { ask: m.ask, title: ask.ask.title, choice, line } });
      noticeAfter(t, link, m.id, `${link.name} answered`);
      return true;
    }
    case "receipt": {
      const whats = ["delivered", "read", "opened", "watched"];
      if (!whats.includes(m.what) || !Array.isArray(m.ids) || !m.ids.length || m.ids.length > 500 || !m.ids.every((x: unknown) => typeof x === "string" && mc.ID.test(x))) return false;
      const field = ({ delivered: "deliveredAt", read: "readAt", opened: "openedAt", watched: "watchedAt" } as const)[m.what as "read"];
      // one receipt rewrites at most RECEIPT_PAGES files of older messages (the live file aside): an id on a page past
      // those is let go (that message keeps the state it had), so one receipt can't make this OS rewrite every page
      const pages = new Set<string>();
      for (const id of new Set(m.ids as string[])) {
        const page = pageOf(t, link, id);
        if (page && !pages.has(page) && !t.files.has(page)) {
          if (pages.size >= RECEIPT_PAGES) continue;
          pages.add(page);
        }
        const it = itemOf(t, link, id, (i) => i.dir === "out");
        if (!it?.out) continue;
        if (it.out.state !== "failed") it.out.state = "delivered"; // read, opened or watched: it got there too
        it.out[field] ??= m.at;
      }
      t.after.push(() => changed(link.id));
      return true;
    }
    case "control": {
      // order matters for these: one is applied only when its counter is past the last one applied on this link, so a
      // control sent again or arriving late (an older one after a newer) changes nothing
      const newer = link.ctlN === undefined || m.n > link.ctlN;
      if (m.what === "box") {
        if (!mc.boxKeyOf(m.box, link.sign)) return false;
        if (newer) { adoptBox(t, link, m.box, m.n); link.ctlN = m.n; }
        return true;
      }
      if (m.what === "receipts" && typeof m.on === "boolean") {
        if (newer) {
          // An old peer ignored our first advertisement. Echo once on the
          // transition, retaining a retry flag if the control queue is full.
          if (link.handle) {
            if ((!link.albums && m.albums === 1) || (!link.undo && m.undo === 1) || (!link.reacts && m.reacts === 1))
              link.advertised = !!queue(t, link, "control", { what: "receipts", on: t.links.settings.receipts }, now, { quiet: true });
            link.albums = m.albums === 1;
            link.undo = m.undo === 1;
            link.reacts = m.reacts === 1;
          }
          link.theirReceipts = m.on;
          link.ctlN = m.n;
          t.after.push(() => changed(link.id));
        }
        return true;
      }
      if (m.what === "react") return takeReaction(t, link, m);
      return false;
    }
    default: return false;
  }
}
/** Their box key from whatever brought it (a door call, an answer, a sealed control), signed by their card key, when the
 *  signed counter it came with is past the one their newest came with. Its own time doesn't order it (a clock can be
 *  set back); one this OS already has is nothing new. */
function newerBox(link: Link, value: unknown, n: unknown): mc.BoxKey | null {
  if (!posInt(n) || n <= (link.boxN ?? 0)) return null;
  const b = mc.boxKeyOf(value, link.sign);
  if (!b || b.createdAt > Date.now() + SKEW || link.boxes.some((x) => x.id === b.id)) return null;
  return b;
}
/** Their newer box key (see newerBox). An older or a bad one changes nothing. A newer one seals what waited for their
 *  OS to come back. */
function adoptBox(t: Tx, link: Link, value: unknown, n: unknown) {
  const b = newerBox(link, value, n);
  if (!b) return;
  link.boxes = [...link.boxes, b].slice(-3);
  link.boxN = n as number;
  sealWaiting(t, link, Date.now());
}
/** A link stops: nothing more goes either way, and what waited (sealed messages, locked notes' values) is wiped. */
function end(t: Tx, link: Link, state: PersonState, now: number) {
  link.state = state;
  t.after.push(() => { firstUndos.delete(link.id); resumed.delete(link.id); });
  const pending = (t.files.get(ALBUMS) as Album[] | undefined) ?? jobs();
  releaseAlbums(t, pending, pending.filter(a => a.link === link.id), "The link stopped before it went.");
  t.after.push(() => { retryFiles.delete(link.id); retryWait.delete(link.id); fileReplies.delete(link.id); });
  t.after.push(() => contactPhotos.delete(link.id));
  link.endedAt ??= now;
  const out = t.out(link.id);
  for (const o of out.items) {
    const it = OWNER_KINDS.has(o.kind) ? itemOf(t, link, o.msg, (i) => i.dir === "out") : null;
    if (it?.out && it.out.state === "queued") it.out = { ...it.out, state: "failed", why: "The link stopped before it went." };
  }
  out.items = []; out.bytes = 0;
  const locked = t.locked(link.id);
  for (const id of Object.keys(locked.notes)) {
    const it = itemOf(t, link, id, (i) => i.dir === "in" && i.kind === "locked");
    if (it?.locked) { it.locked.state = "gone"; it.locked.opensLeft = 0; }
  }
  locked.notes = {};
  delete locked.handoff;
  delete locked.filing;
  t.after.push(() => { stopCarrier(link.id); wake(link.id); changed(link.id); });
}
/** What came in on one batch, kept; then one delivered receipt for all of it. */
function receiveAll(t: Tx, link: Link, envs: mc.Envelope[], now: number) {
  const delivered: string[] = [];
  const results = envs.map((env) => { const r = receive(t, link, env, now, delivered); return r.got === "dropped" ? { id: env.id, ok: false, why: r.why } : { id: env.id, ok: true }; });
  if (delivered.length && link.state === "active") receipt(t, link, "delivered", delivered, now);
  return results;
}
/** The places a caller says it couldn't open (from its inbox call or acknowledgment): place → reason class. */
function refusedOf(v: unknown): Map<number, Why> {
  const m = new Map<number, Why>();
  if (Array.isArray(v)) for (const r of v.slice(0, 2000)) if (obj(r) && posInt(r.seq) && typeof r.why === "string" && WHYS.has(r.why)) m.set(r.seq, r.why as Why);
  return m;
}
/** A gap line in a thread, where it stands now (see Gap). */
function gapIn(t: Tx, link: Link, who: Gap["who"], now: number) {
  const b = t.book(link.id);
  // this OS went back: the line sits where the thread stood when it started (what's after it was written since); the
  // other OS went back: where this thread stands now
  const after = who === "mine" && link.mark !== undefined ? Math.min(link.mark, b.next - 1) : b.next - 1;
  (b.gaps ??= []).push({ at: now, after, who });
  t.after.push(() => changed(link.id));
}
/** Where a caller says it is in this OS's queue for it (`q` and `after`, on an inbox call or an acknowledgment). A
 *  place counts only in the queue it was taken in. In it, everything handed over up to that place was taken (one it
 *  said it couldn't open is marked so). A place past anything ever handed over means this OS came back from an older
 *  copy of its data: the queue takes a new identity (no place from before counts in it), nothing is taken, and the
 *  thread says so. A place behind what the caller already said it had means the caller came back from one: its thread
 *  says so once. A place in no queue (none, another one) takes nothing. */
function place(t: Tx, link: Link, q: string | null, after: number, refused: Map<number, Why>, now: number) {
  const out = t.out(link.id);
  if (!out.q) { out.q = mc.newId(12); return; }
  if (q !== out.q || link.state !== "active") return;
  if (after > (out.high ?? 0)) {
    out.q = mc.newId(12);
    delete out.high; delete out.floor; delete out.floorAt; delete out.back;
    gapIn(t, link, "mine", now);
    delete link.mark;
    return;
  }
  if (after < (out.floor ?? 0)) {
    if (out.back !== out.floor) { out.back = out.floor; gapIn(t, link, "theirs", now); }
    delete link.mark;
    return;
  }
  delete link.mark;
  taken(t, link, after, now, refused);
}
/** The other OS took everything up to `upTo` from the queue (each one it said it couldn't open is marked so, never
 *  dropped without the sender's item being told), and that's now the place it's known to have. Only for a place in this
 *  queue and no further than what was handed over (place() sees to both). */
function taken(t: Tx, link: Link, upTo: number, now: number, refused = new Map<number, Why>()) {
  const out = t.out(link.id);
  if (upTo > (out.floor ?? 0)) { out.floor = upTo; out.floorAt = now; }
  const gone = out.items.filter((o) => o.seq <= upTo);
  if (!gone.length) return;
  out.items = out.items.filter((o) => o.seq > upTo);
  out.bytes = out.items.reduce((n, o) => n + o.bytes, 0);
  settledUndo(t,link,gone);
  for (const o of gone) sent(t, link, o.msg, o.kind, !refused.has(o.seq), now, refused.get(o.seq));
}
function sent(t: Tx, link: Link, msg: string, kind: string, ok: boolean, now: number, why?: unknown) {
  if (!OWNER_KINDS.has(kind)) return;
  const it = itemOf(t, link, msg, (i) => i.dir === "out");
  if (!it?.out || it.out.state !== "queued") return;
  it.out = ok ? { ...it.out, state: "sent", sentAt: now } : { ...it.out, state: "failed", why: undelivered(why) };
  if (it.locked && it.locked.state === "sending") it.locked.state = ok ? "sealed" : "gone";
  t.after.push(() => changed(link.id));
}

/** Locked notes still waiting to be picked up when their time ran out: taken back out of the queue, each one said on
 *  the sender's card. Never one a host already handed over (its acknowledgment settles that one: the other OS keeps a
 *  note that came in late as run out itself). */
function ranOut(t: Tx, l: Link, now: number): number {
  const out = t.out(l.id), handed = l.role === "host" ? out.high ?? 0 : 0;
  const late = out.items.filter((o) => o.expiresAt && o.expiresAt <= now && o.seq > handed);
  if (!late.length) return 0;
  out.items = out.items.filter((o) => !late.includes(o));
  out.bytes = out.items.reduce((n, o) => n + o.bytes, 0);
  for (const o of late) {
    const it = itemOf(t, l, o.msg, (i) => i.dir === "out");
    if (it?.out) it.out = { ...it.out, state: "failed", why: "Couldn't be delivered. Their OS was away too long." };
    if (it?.locked) it.locked.state = "gone";
  }
  t.after.push(() => changed(l.id));
  return late.length;
}

// ── the door: what another OS calls (POST link, inbox, send, ack) ─────
// Every call carries x-bwos-at (whole ms), x-bwos-nonce and x-bwos-sig: the caller's card key over the method, the path,
// the link (x-bwos-link; none on the first knock), the time, the nonce and the body's SHA-256. The first knock is signed
// by the card it brings; every later call by the card this OS pinned when the link was made. There is no key to copy:
// a request copied off the wire is good at most once, and only as it was. Until a call is proved that way, nothing
// this door says is signed: every refusal before then is one plain answer, the same whatever was wrong, counted as a wrong try. Once it
// is proved, every answer is signed by this OS's card key over the whole call it answers and both card keys, so the
// caller can tell this OS's word from anyone else's, and no answer can be handed to another call.
export const isDoorPath = (path: string) => path === DOOR || path.startsWith(DOOR + "/");
const SKEW = 10 * MIN;                // a call's time may be this far from this OS's clock
const NONCES_MAX = 20_000;            // calls remembered per link, for that long
const HELD_PER_ADDRESS = forTest("BWOS_MESSAGES_HELD_PER_ADDRESS") || 16;
const MISSES_MAX = 10_000;            // addresses with wrong tries, remembered at once
type Head = { link: string; at: number; nonce: string; sig: string };
function headOf(req: IncomingMessage): Head | null {
  const one = (n: string) => { const v = req.headers[n]; return typeof v === "string" ? v : null; };
  const link = one("x-bwos-link") ?? "", at = one("x-bwos-at"), nonce = one("x-bwos-nonce"), sig = one("x-bwos-sig");
  if ((link && !mc.ID.test(link)) || !at || !/^\d{1,16}$/.test(at) || !nonce || !mc.ID.test(nonce) || !sig || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return null;
  return { link, at: Number(at), nonce, sig };
}

// calls seen, per link (or per card for a first knock): a nonce is good once, and only inside the time window. Kept in
// memory; after a restart a call must be dated after the start (no allowance), so nothing from before it can be sent
// again. (A caller whose clock runs behind this one's is refused for that long after each start, and tries again.)
const nonces = new Map<string, Map<string, number>>();
function fresh(scope: string, h: Head): "ok" | "clock" | "replay" | "busy" {
  const now = Date.now();
  if (Math.abs(now - h.at) > SKEW || h.at < started) return "clock";
  const seen = nonces.get(scope);
  if (!seen) return "ok";
  if (seen.has(h.nonce)) return "replay";
  if (seen.size >= NONCES_MAX) {
    for (const [n, at] of seen) if (now - at > 2 * SKEW) seen.delete(n);
    if (seen.size >= NONCES_MAX) return "busy";
  }
  return "ok";
}
/** Spend a nonce (only once its call is known to be signed). False: it was spent meanwhile. */
function spend(scope: string, h: Head) {
  let seen = nonces.get(scope);
  if (!seen) nonces.set(scope, (seen = new Map()));
  if (seen.has(h.nonce)) return false;
  seen.set(h.nonce, Date.now());
  return true;
}

// wrong tries (an unknown link or token, a signature that doesn't check, a call sent again, a body that isn't JSON):
// counted per address, each answered a little late, and an address with too many waits it out. Only a call that fails
// is ever held to that: a signed call goes through whoever else tried from the same address.
const misses = new Map<string, { count: number; until: number }>();
function addressOf(req: IncomingMessage) {
  const socket = req.socket.remoteAddress ?? "unknown";
  // behind the OS's own reverse proxy on this machine, the address it saw is the last one it added
  const loopback = /^(::1|127\.|::ffff:127\.)/.test(socket);
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean).at(-1);
  return loopback && forwarded ? forwarded.slice(0, 64) : socket;
}
function lockedOut(addr: string) {
  const m = misses.get(addr);
  if (!m) return false;
  if (Date.now() > m.until) { misses.delete(addr); return false; }
  return m.count >= WRONG_MAX;
}
async function missed(addr: string) {
  const now = Date.now(), m = misses.get(addr);
  if (!m || now > m.until) {
    misses.delete(addr);
    if (misses.size >= MISSES_MAX) for (const [k, v] of misses) if (now > v.until) misses.delete(k);
    // still full: the oldest go (a map keeps the order things went in)
    while (misses.size >= MISSES_MAX) misses.delete(misses.keys().next().value!);
    misses.set(addr, { count: 1, until: now + WRONG_WINDOW });
  } else m.count++;
  await sleep(WRONG_DELAY_MS);
}

// held inbox requests: one per link (a new one answers the old one at once), and only so many from one address
const waiters = new Map<string, Set<() => void>>();
const heldFrom = new Map<string, number>();
/** Hold an inbox request until something new comes for its link (or `ms`). False: not held (too many from there). The
 *  link's own older held request is answered first, so a new one never counts against its own old one. */
function hold(id: string, ms: number, res: ServerResponse, addr: string): Promise<boolean> {
  let set = waiters.get(id);
  for (const older of [...(set ?? [])]) older();
  if ((heldFrom.get(addr) ?? 0) >= HELD_PER_ADDRESS) return Promise.resolve(false);
  return new Promise((done) => {
    set = waiters.get(id);
    if (!set) waiters.set(id, (set = new Set()));
    heldFrom.set(addr, (heldFrom.get(addr) ?? 0) + 1);
    // (the caller was there for as long as its request was held: that's when it was last heard from)
    const finish = () => {
      clearTimeout(timer);
      if (!set!.delete(finish)) return;
      knocked.set(id, Date.now());
      const n = (heldFrom.get(addr) ?? 1) - 1;
      if (n > 0) heldFrom.set(addr, n); else heldFrom.delete(addr);
      res.off("close", finish);
      done(true);
    };
    const timer = setTimeout(finish, ms);
    set.add(finish);
    res.once("close", finish);
  });
}
function wake(id: string) { for (const f of [...(waiters.get(id) ?? [])]) f(); }
const wakeAll = () => { for (const id of [...waiters.keys()]) wake(id); };

// ── whether the other OS can be reached right now (in memory: a restart starts over) ─────
// A caller knows from its own calls (failing since when); a host from the caller's knocks (the last one, or a request
// it's holding open now). Only a link that's on can be away; one that stopped says how it stopped instead.
const started = Date.now();
const failing = new Map<string, number>(), knocked = new Map<string, number>();
// links whose host said, signed, that it doesn't know them: since when (nothing is ended or wiped for it)
const unconfirmed = new Map<string, number>();
function awayOf(l: Link): number | null {
  if (!live(l) || l.handle) return null;
  const now = Date.now();
  if (l.role === "caller") { const since = failing.get(l.id); return since !== undefined && now - since >= AWAY_MS ? since : null; }
  if (waiters.get(l.id)?.size) return null;
  const last = Math.max(knocked.get(l.id) ?? started, started);
  return now - last >= QUIET_MS ? last : null;
}
// Going away has no event of its own (time passes), so whether an open screen was told is kept, and a failed call and
// the carry loop look again: a screen hears it both ways.
const toldAway = new Set<string>();
function tellAway(l: Link) {
  const now = live(l) && awayOf(l) !== null;
  if (now === toldAway.has(l.id)) return;
  if (now) { toldAway.add(l.id); firstUndos.delete(l.id); } else toldAway.delete(l.id);
  changed(l.id);
}
function knock(l: Link) {
  const was = awayOf(l);
  knocked.set(l.id, Date.now());
  if (was !== null) resumed.set(l.id,Date.now());
  toldAway.delete(l.id);
  if (was !== null) changed(l.id);
}
function reached(id: string) {
  const l = loadLinks().links.find((x) => x.id === id), was = l ? awayOf(l) : null;
  if (was !== null) resumed.set(id,Date.now());
  failing.delete(id);
  toldAway.delete(id);
  if (was !== null) changed(id);
}
function unreached(id: string) {
  if (!failing.has(id)) failing.set(id, Date.now());
  try { const l = loadLinks().links.find((x) => x.id === id); if (l) tellAway(l); } catch { /* unreadable: the screen says so itself */ }
}

type DoorKit = { json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage, max?: number) => Promise<any> };
/** A body that couldn't be read. `close`: the answer ends the connection (what's still coming isn't read). */
class BodyError extends Error { code: number; close: boolean; constructor(code: number, msg: string, close = false) { super(msg); this.code = code; this.close = close; } }
// bodies coming in now: each one's stop (switching Messages off stops them all), and how many come from each address
const reading = new Set<() => void>();
const readingFrom = new Map<string, number>();
/** A call's body, its exact bytes. One past `max` is read to its end and thrown away (so the answer, a plain 413, reaches
 *  the other OS on a connection that stays usable), unless it goes on past four times that. Only so many come in at
 *  once (from one address, and in all), each must be in within BODY_MS, and switching Messages off stops them: then the
 *  answer ends the connection and nothing more of it is read. */
function readRaw(req: IncomingMessage, max: number, addr: string): Promise<Buffer> {
  if (reading.size >= READING_MAX || (readingFrom.get(addr) ?? 0) >= READING_PER_ADDRESS) return Promise.reject(new BodyError(429, "That's a lot at once. Wait a little.", true));
  readingFrom.set(addr, (readingFrom.get(addr) ?? 0) + 1);
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    const finish = () => {
      if (over) return false;
      over = true;
      clearTimeout(timer);
      reading.delete(stop);
      const n = (readingFrom.get(addr) ?? 1) - 1;
      if (n > 0) readingFrom.set(addr, n); else readingFrom.delete(addr);
      return true;
    };
    const cut = (e: BodyError) => { if (finish()) fail(e); };
    const stop = () => cut(new BodyError(404, features.FEATURE_OFF, true));
    reading.add(stop);
    const timer = setTimeout(() => cut(new BodyError(408, "That took too long to arrive.", true)), BODY_MS);
    req.on("data", (c: Buffer) => {
      if (over) return;
      size += c.length;
      if (size > max * 4) return cut(new BodyError(413, "That's more than this door takes.", true));
      if (size <= max) chunks.push(c);
    });
    req.on("error", () => cut(new BodyError(400, "The request was cut off.")));
    req.on("end", () => { if (finish()) (size > max ? fail(new BodyError(413, "That's more than this door takes.")) : done(Buffer.concat(chunks))); });
  });
}
const DOOR_BODY: Record<string, number> = { "/link": 16_000, "/inbox": 64_000, "/ack": 64_000, "/albums": BATCH_BYTES, "/send": BATCH_BYTES + 64 * 1024, "/remove": 4_000 };

/** A body or an answer as an OS writes one: strict UTF-8, a JSON object, and not a byte bigger than that object written
 *  plainly (no spaces, no escapes an OS doesn't write), so the size an envelope is measured at is the size it came at,
 *  both ways. Null otherwise. */
function plainJson(raw: Buffer): Record<string, any> | null {
  const text = utf8Of(raw);
  if (text === null) return null;
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!obj(v) || raw.length > Buffer.byteLength(JSON.stringify(v))) return null;
  return v;
}
/** An envelope's size as it crosses: written plainly (as plainJson holds every body and answer to). */
const envBytes = (env: mc.Envelope) => Buffer.byteLength(JSON.stringify(env));
/** Messages was switched off while this call waited: a plain 404, nothing else (as the door answers when it's off). */
function switchedOff(res: ServerResponse) {
  if (res.headersSent) return;
  res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify({ error: features.FEATURE_OFF }));
}
/** A call this door has proved: exactly as it was signed, and the card key that signed it (the pinned one, or on a first
 *  knock the card it brings). Only then is anything signed. */
type Proved = { call: mc.DoorCall; caller: string };
/** An answer to a proved call: signed by this OS's card key over that whole call and both card keys. */
function answer(res: ServerResponse, code: number, data: Record<string, unknown>, proved: Proved) {
  // (with this OS's box key, the counter it goes with on this link: the other OS takes a box key only past it)
  const own = proved.call.link ? loadLinks().links.find((l) => l.id === proved.call.link) : undefined;
  // Unknown invites and ended links all get the same response shape, with no profile updates.
  const share = own ? live(own) : code === 200;
  const bytes = Buffer.from(JSON.stringify(share
    ? { ...data, card: myCard(), box: myBox(), n: own?.n ?? 0 } : data), "utf8");
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8", "content-length": bytes.length, "cache-control": "no-store",
    "x-bwos-sig": mc.signAnswer(identity().sign, { status: code, body: bytes, call: proved.call, caller: proved.caller }),
  });
  res.end(bytes);
}
/** An answer nobody signed (before a call is proved, or when it can't be). A caller reads one as "can't reach", never
 *  as anything that changes a link. */
function plain(res: ServerResponse, code: number, data: Record<string, unknown>) {
  const bytes = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": bytes.length, "cache-control": "no-store" });
  res.end(bytes);
}
const NOT_USABLE = { state: "denied", error: "That request isn't one this OS can use." };
/** Any refusal before the call is proved (no signature, an unknown link, a time too far off, a nonce used already, a
 *  signature that doesn't check): one plain answer, the same whatever was wrong, counted as a wrong try. */
async function deny(res: ServerResponse, addr: string) {
  if (lockedOut(addr)) return plain(res, 429, { state: "busy", error: TOO_MANY });
  await missed(addr);
  return plain(res, 401, NOT_USABLE);
}
type Reply = (code: number, data: Record<string, unknown>) => void;
/** A wrong try from a proved caller (a body that isn't plain JSON, an invite nobody made): counted against the address
 *  (an address with too many is told to wait), then answered. */
async function refuse(addr: string, reply: Reply, code: number, state: string, error: string) {
  if (lockedOut(addr)) return reply(429, { state: "busy", error: TOO_MANY });
  await missed(addr);
  return reply(code, { state, error });
}
/** A link that isn't active answers its knock with where it stands. */
function gate(link: Link): { code: number; body: Record<string, unknown> } | null {
  if (link.state === "active") return null;
  if (link.state === "asked") return { code: 409, body: { state: "waiting", error: "Waiting for a yes." } };
  return { code: 410, body: { state: link.state === "refused" ? "refused" : "ended", error: "This link has stopped." } };
}

export async function serveDoor(req: IncomingMessage, res: ServerResponse, url: URL, kit: DoorKit) {
  res.setHeader("referrer-policy", "no-referrer");
  const ctx: { proved?: Proved } = {};
  try { return await door(req, res, url, kit, ctx); }
  catch (e: any) {
    if (res.headersSent) return;
    // a body cut off (too slow, too much at once, Messages switched off): the answer ends the connection
    if (e instanceof BodyError && e.close) {
      res.setHeader("connection", "close");
      res.once("finish", () => req.destroy());
      if (e.code === 404) return switchedOff(res);
    }
    const code = e instanceof ContentError || e instanceof BodyError ? e.code : 500;
    if (code === 500) console.error(`[messages] the door failed (${e?.code ?? e?.name ?? "error"}).`);
    const error = code === 500 ? "Something went wrong here. Try again in a moment." : e.message;
    // (signed only once the call was proved, bound to it; before that plain, which a caller reads as "can't reach")
    if (ctx.proved) { try { return answer(res, code, { state: "error", error }, ctx.proved); } catch { /* plain, below */ } }
    return kit.json(res, code, { error });
  }
}
async function door(req: IncomingMessage, res: ServerResponse, url: URL, kit: DoorKit, ctx: { proved?: Proved }) {
  const method = req.method ?? "GET", rel = url.pathname.slice(DOOR.length), addr = addressOf(req);
  if (method !== "POST" || !Object.hasOwn(DOOR_BODY, rel)) return kit.json(res, 404, { error: "not found" });
  // an OS that never made an invite has nothing to sign with and nothing to protect
  if (!hasIdentity()) return kit.json(res, 404, { error: "Messages isn't set up on this OS yet." });
  const h = headOf(req);
  if (!h) return deny(res, addr);
  if (rel === "/link") return linkDoor(req, res, url, h, addr, ctx);
  // which link, how fresh, and whether its nonce was used: all before the body is read (and none of it said)
  const link = loadLinks().links.find((l) => l.id === h.link && l.role === "host" && !l.handle);
  if (!link || fresh(link.id, h) !== "ok") return deny(res, addr);
  // a send or an acknowledgment on a link that isn't on: refused before its body comes in (plainly, as nothing is proved
  // yet); the caller hears where the link stands from its inbox call, which is answered signed
  if (((rel === "/send" || rel === "/ack") && link.state !== "active") || (rel === "/albums" && !albumActive(link))) {
    res.setHeader("connection", "close");
    res.once("finish", () => req.destroy());
    return deny(res, addr);
  }
  const raw = await readRaw(req, DOOR_BODY[rel], addr);
  const call: mc.DoorCall = { method, path: url.pathname, link: link.id, at: h.at, nonce: h.nonce, body: raw };
  if (!mc.verifyDoor(link.sign, call, h.sig) || !spend(link.id, h)) return deny(res, addr);
  // proved: from here every answer is signed, bound to this very call
  const proved: Proved = (ctx.proved = { call, caller: link.sign });
  const reply: Reply = (code, data) => answer(res, code, data, proved);
  const input = plainJson(raw);
  if (!input) return refuse(addr, reply, 400, "denied", "That isn't JSON written plainly.");
  // (switched off while its body came in: nothing)
  if (!features.on("messages")) return switchedOff(res);
  knock(link);
  if (rel === "/albums") {
    const current = albumLink(link.id, link.fp);
    if (!current.albums) return reply(409, { state: "denied" });
    try {
      receiveWindow(link.id, input.batch);
      return reply(200, { state: "active", batch: sendWindow(current) });
    } catch { return reply(409, { state: "busy" }); }
  }
  if (rel === "/inbox") return inboxDoor(res, link.id, input, reply, addr);
  if (rel === "/send") return sendDoor(link.id, input, reply);
  if (rel === "/remove") return removeDoor(link.id, input, reply);
  return ackDoor(link.id, input, reply);
}

async function linkDoor(req: IncomingMessage, res: ServerResponse, url: URL, h: Head, addr: string, ctx: { proved?: Proved }) {
  const raw = await readRaw(req, DOOR_BODY["/link"], addr);
  const input = plainJson(raw);
  // the knock is signed by the card it brings: whoever knocks holds that card's key (until that's proved, nothing is said)
  const card = cardOf(input?.card);
  const call: mc.DoorCall = { method: "POST", path: url.pathname, link: "", at: h.at, nonce: h.nonce, body: raw };
  if (!input || !card || h.link || !mc.verifyDoor(card.sign, call, h.sig)) return deny(res, addr);
  if (!features.on("messages")) return switchedOff(res);
  const scope = `knock:${card.sign}`;
  if (fresh(scope, h) !== "ok" || !spend(scope, h)) return deny(res, addr);
  const proved: Proved = (ctx.proved = { call, caller: card.sign });
  const reply: Reply = (code, data) => answer(res, code, data, proved);
  let token: Buffer | null = null;
  try { token = mc.unb64u(input?.token, 32); } catch { token = null; }
  const hash = token ? createHash("sha256").update(token).digest() : null;
  const invite = hash ? loadLinks().invites.find((i) => { const x = Buffer.from(i.hash, "hex"); return x.length === hash.length && timingSafeEqual(x, hash); }) : undefined;
  if (!invite || isBlocked(card.sign)) return refuse(addr, reply, 401, "unknown", "That invite isn't recognized. Ask for a new one.");
  // a knock tried again (its answer lost on the way) by the very card that used the invite gets the same answer
  if (invite.usedAt) {
    const l = invite.sign === card.sign && invite.link ? loadLinks().links.find((x) => x.id === invite.link) : undefined;
    if (l && live(l)) return reply(200, { state: l.state === "asked" ? "waiting" : "active", link: l.id });
    if (l?.state === "refused") return reply(410, { state: "refused", error: "This link has stopped." });
    return reply(410, { state: "used", error: "That invite was already used. Ask for a new one." });
  }
  if (invite.expiresAt <= Date.now()) return reply(410, { state: "expired", error: "That invite ran out. Ask for a new one." });
  // its box key as signed by its card, and fresh: made in the last 8 days (an OS makes one every 7), not dated ahead
  const box = mc.boxKeyOf(input?.box, card.sign);
  if (!box || !boxFresh(box, Date.now())) return reply(400, { state: "denied", error: "That request isn't one this OS can use." });
  if (card.sign === identity().sign.pub) return reply(400, { state: "denied", error: "That's this OS's own invite." });
  if (loadLinks().links.some((l) => live(l) && l.sign === card.sign)) return reply(409, { state: "denied", error: "You're already linked." });
  const now = Date.now();
  const made = change((t) => {
    const inv = t.links.invites.find((i) => i.id === invite.id);
    if (!inv || inv.usedAt) throw bad("That invite was already used. Ask for a new one.", 410);
    const link: Link = {
      id: mc.newId(), role: "host", state: "asked", name: card.name, sign: card.sign, fp: mc.fp(card.sign), boxes: [box],
      checked: false, n: 0, theirReceipts: true, cursor: 0, createdAt: now,
    };
    inv.usedAt = now; inv.link = link.id; inv.sign = card.sign;
    t.links.links.push(link);
    noticeAfter(t, link, "asked", `${link.name} wants to connect`, "Open Messages to say yes or no.");
    t.after.push(() => changed(link.id));
    return link;
  });
  knock(made);
  return reply(200, { state: "waiting", link: made.id });
}

async function sendDoor(id: string, input: any, reply: Reply) {
  const link = loadLinks().links.find((l) => l.id === id)!;
  const g = gate(link);
  if (g) return reply(g.code, g.body);
  const envs = Array.isArray(input.envs) && input.envs.length >= 1 && input.envs.length <= BATCH ? input.envs.map(mc.envelopeOf) : null;
  if (!envs || envs.some((e: mc.Envelope | null) => !e)) return reply(400, { state: "denied", error: "Those aren't messages this OS can take." });
  // measured before anything is kept (or the hour's allowance spent): what's here and what came, against the folder's cap
  const bytes = (envs as mc.Envelope[]).reduce((n, e) => n + envBytes(e), 0);
  if (reservedUse() + bytes > QUOTA) return reply(507, { state: "full", error: "This OS is full and can't take more messages." });
  if (!rate(id, envs.length)) return reply(429, { state: "busy", error: "That's a lot at once. Wait a little, then send the rest." });
  const results = change((t) => {
    const l = t.link(id)!;
    adoptBox(t, l, input.box, input.n);
    return receiveAll(t, l, envs as mc.Envelope[], Date.now());
  });
  return reply(200, { state: "active", results });
}

async function inboxDoor(res: ServerResponse, id: string, input: any, reply: Reply, addr: string) {
  const num = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  const after = num(input.after), wait = Math.min(HOLD_S, num(input.wait));
  const q = typeof input.q === "string" && mc.ID.test(input.q) ? input.q : null;
  // a caller still waiting for the yes is answered at once once there is one (holding it would leave it waiting)
  const theyWait = input.state === "waiting";
  // its current box key on every call (waiting too), where it says it is, and what ran out before it was handed over
  change((t) => {
    const l = t.link(id)!, now = Date.now();
    adoptBox(t, l, input.box, input.n);
    if (!!l.undo !== (input.undo === 1)) { l.undo = input.undo === 1; t.after.push(() => changed(id)); }
    if (!!l.reacts !== (input.reacts === 1)) { l.reacts = input.reacts === 1; t.after.push(() => changed(id)); }
    if (!!l.albums !== (input.albums === 1)) { l.albums = input.albums === 1; t.after.push(() => changed(id)); }
    if (l.state === "active") { ranOut(t, l, now); place(t, l, q, after, refusedOf(input.refused), now); }
  });
  // what's handed over: from the start of the queue (everything not taken yet), in order, never from where the caller
  // says it is; one waiting for their OS to come back with a new key holds what's behind it (sealed, in order, then)
  const pending = () => {
    const out: { seq: number; env: mc.Envelope }[] = [];
    let size = 0;
    for (const o of loadOut(id).items) {
      if (!o.env || out.length >= INBOX_ITEMS || (out.length && size + o.bytes > INBOX_BYTES)) break;
      out.push({ seq: o.seq, env: o.env }); size += o.bytes;
    }
    return out;
  };
  const current = () => loadLinks().links.find((l) => l.id === id);
  let l = current();
  // held only while the caller's place is in this queue, it isn't behind what it already said it had, and there's
  // nothing for it; otherwise told at once (a caller that came back from an older copy hears so straight away)
  const o0 = loadOut(id), current0 = q !== null && q === o0.q && after >= (o0.floor ?? 0);
  if (l && (l.state === "asked" || (l.state === "active" && !theyWait && current0 && !pending().length && !(l.albums && hasWindow(id)))) && wait > 0) {
    await hold(id, wait * 1000, res, addr);
    // (Messages switched off while it was held: answered with nothing)
    if (!features.on("messages")) return switchedOff(res);
    l = current();
  }
  // (taken off here while it was held: for this proved caller that's the link stopping)
  if (!l) return reply(410, { state: "ended", error: "This link has stopped." });
  if (l.state === "asked") return reply(200, { state: "waiting", items: [] });
  const g = gate(l);
  if (g) return reply(g.code, g.body);
  const items = pending();
  // what's handed over is all a place can ever count for
  change((t) => {
    const o = t.out(id);
    o.q ??= mc.newId(12);
    for (const entry of o.items.slice(0, items.length)) handed(id, entry.target ?? entry.msg);
    if (items.length && items.at(-1)!.seq > (o.high ?? 0)) o.high = items.at(-1)!.seq;
  });
  // the queue's identity, and the place the caller is known to have (a caller behind it came back from an older copy)
  const out = loadOut(id);
  return reply(200, { state: "active", albums: 1, undo: 1, reacts: 1, filesWaiting: hasWindow(id), q: out.q, items, floor: out.floor ?? 0, floorAt: out.floorAt ?? null });
}

async function ackDoor(id: string, input: any, reply: Reply) {
  const link = loadLinks().links.find((l) => l.id === id)!;
  const g = gate(link);
  if (g) return reply(g.code, g.body);
  if (!Number.isSafeInteger(input.upTo) || input.upTo < 0) return reply(400, { state: "denied", error: "That request isn't one this OS can use." });
  const q = typeof input.q === "string" && mc.ID.test(input.q) ? input.q : null;
  change((t) => { const l = t.link(id)!; adoptBox(t, l, input.box, input.n); place(t, l, q, input.upTo, refusedOf(input.refused), Date.now()); });
  const out = loadOut(id);
  return reply(200, { state: "active", q: out.q, floor: out.floor ?? 0 });
}
/** The caller's OS says it removed this OS (signed, so it's theirs, with its counter): the link stops here too. A
 *  removal whose counter isn't past the last control applied is answered with where things stand, and changes nothing. */
async function removeDoor(id: string, input: any, reply: Reply) {
  const r = change((t): { stale: number } | null => {
    const l = t.link(id);
    if (!l || !live(l)) return null;
    if (!posInt(input.n)) return { stale: -1 };
    if (l.ctlN !== undefined && input.n <= l.ctlN) return { stale: l.ctlN };
    l.ctlN = input.n;
    end(t, l, "ended", Date.now());
    noticeAfter(t, l, "ended", `${l.name} removed you`, "Messages with them have stopped.");
    return null;
  });
  if (r?.stale === -1) return reply(400, { state: "denied", error: "That request isn't one this OS can use." });
  if (r) return reply(409, { state: "stale", ctl: r.stale, error: "That removal is older than what this OS last had from yours." });
  return reply(200, { state: "ended" });
}

// messages that came in on each link in the last hour (in memory), whichever way they came: the host's door or the caller's
// inbox. One allowance for both.
const counts = new Map<string, number[]>();
const recentOf = (id: string) => { const now = Date.now(), recent = (counts.get(id) ?? []).filter((at) => now - at < HOUR); counts.set(id, recent); return recent; };
const allowance = (id: string) => Math.max(0, IN_HOURLY - recentOf(id).length);
/** How long until the hour's allowance on a link has room again. */
const freeIn = (id: string) => { const r = recentOf(id); return r.length < IN_HOURLY ? 0 : r[r.length - IN_HOURLY] + HOUR - Date.now(); };
function rate(id: string, n: number) {
  const recent = recentOf(id);
  if (recent.length + n > IN_HOURLY) return false;
  const now = Date.now();
  for (let i = 0; i < n; i++) recent.push(now);
  return true;
}

// ── calling another OS's door ────────────────────────────
class Unreachable extends Error {}
let dispatcher: Agent | undefined, privateDispatcher: Agent | undefined, publicDispatcher: Agent | undefined, undici: typeof import("undici") | undefined;
/** Resolves a name for a call that must go out to the internet: refused when any of its addresses is on the owner's own
 *  network (an https address the owner didn't say yes to as one of theirs never turns into one). */
async function fenced(origin: string, local: boolean) {
  // loaded on first use, after Node's own fetch is set up (as server/connected-projects.ts does). Plain http goes only to
  // an address on the owner's own network; https to the public internet only (the strict check link previews use),
  // unless the owner said yes to an invite on their own network. Both checked again when the socket connects; an
  // address written as a bare IP is never looked up, so it's checked here, before anything is sent.
  const host = new URL(origin).hostname.replace(/^\[|\]$/g, ""), http = origin.startsWith("http:");
  if (isIP(host) && (http ? !ownNetworkIp(host) : !local && blockedPublicIp(host))) throw new FenceError("That address can't be used.");
  const { Agent } = (undici ??= await import("undici"));
  const make = (lookup: unknown) => new Agent({ connect: { lookup: lookup as any, timeout: TIMEOUT_MS }, headersTimeout: (HOLD_S + 20) * 1000, bodyTimeout: TIMEOUT_MS });
  if (http) return (privateDispatcher ??= make(fencedLookup(undefined, { privateOnly: true })));
  if (!local) return (publicDispatcher ??= make(fencedLookup(undefined, { publicOnly: true })));
  return (dispatcher ??= make(fencedLookup()));
}
async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel().catch(() => {}); throw new Unreachable("too large"); }
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); throw new Unreachable("too large"); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
/** Where a call goes: the other OS's address, the link (none on the first knock), and the card key its answers must be
 *  signed by (the one pinned when the link was made, or the invite's). */
type Target = { origin: string; link: string | null; pin: string; local: boolean };
type Answer = { status: number; data: Record<string, any> | null; signed: boolean; other?: mc.Card };
/** One call to another OS's door, signed by this OS's card key. Refuses a redirect, reads at most ANSWER_MAX and gives up
 *  after its time; throws Unreachable when it can't be reached. The answer comes back with whether it's signed by the
 *  pinned key (only such an answer may change anything), and, when it's signed by another card instead, that card. */
async function doorCall(to: Target, path: string, input: unknown, o: { ms?: number; signal?: AbortSignal } = {}): Promise<Answer> {
  const target = new URL(DOOR + path, to.origin);
  if (target.origin !== to.origin) throw new Unreachable("origin");
  const body = Buffer.from(JSON.stringify(input), "utf8"), at = Date.now(), nonce = mc.newId(16);
  const sig = mc.signDoor(identity().sign, { method: "POST", path: target.pathname, link: to.link ?? "", at, nonce, body });
  const timeout = AbortSignal.timeout(o.ms ?? TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(target, {
      method: "POST", redirect: "manual", signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout, dispatcher: await fenced(to.origin, to.local),
      headers: {
        accept: "application/json", "user-agent": UA, "content-type": "application/json",
        "x-bwos-at": String(at), "x-bwos-nonce": nonce, "x-bwos-sig": sig, ...(to.link && { "x-bwos-link": to.link }),
      },
      body,
    } as RequestInit);
  } catch (e: any) {
    throw new Unreachable(e?.cause instanceof FenceError || e instanceof FenceError ? "fence" : "offline");
  }
  if (res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400)) { await res.body?.cancel().catch(() => {}); throw new Unreachable("redirect"); }
  const raw = await readCapped(res, ANSWER_MAX), asig = res.headers.get("x-bwos-sig");
  // (an answer written otherwise than an OS writes it is no answer: nothing in it is used)
  const data: any = raw.length ? plainJson(raw) : null;
  // only an answer to this very call, from this OS to the one it was meant for, counts as signed
  const sent: mc.DoorCall = { method: "POST", path: target.pathname, link: to.link ?? "", at, nonce, body };
  const by = (pub: string) => !!asig && mc.verifyAnswer(pub, { status: res.status, body: raw, call: sent, caller: identity().sign.pub }, asig);
  if (by(to.pin)) return { status: res.status, data, signed: true };
  // not the pinned key: a card that signs this answer itself is shown to the owner, never acted on
  const card = cardOf(data?.card);
  if (card && card.sign !== to.pin && by(card.sign)) return { status: res.status, data, signed: false, other: card };
  return { status: res.status, data, signed: false };
}
const theirError = (data: any, fallback: string) => textOf(data?.error, 200) || fallback;
const targetOf = (l: Link): Target => ({ origin: l.host!, link: l.id, pin: l.sign, local: !!l.local });

/** What a call's answer means for a link. Only an answer signed by the pinned key, bound to the very call it answers,
 *  changes anything; any other (none, an unsigned "removed", one made for another call, another key's) is "can't reach
 *  their OS right now" and leaves the link, its queue and its notes exactly as they are. Another card's signature is
 *  shown to the owner, who decides. Only "ended" or "refused" ends a link (and wipes what waited); "unknown" is an
 *  interruption: everything stays, the screen says the link can't be confirmed, and it's asked again. Null: it ended. */
function heard(link: Link, r: Answer): Record<string, any> | null {
  if (!r.signed) {
    if (r.other) mismatch(link.id, r.other);
    throw new Unreachable("unsigned");
  }
  if (link.mismatch) change((t) => { const l = t.link(link.id); if (l) delete l.mismatch; t.after.push(() => changed(link.id)); });
  const state = r.data?.state;
  if (state === "unknown") {
    if (!unconfirmed.has(link.id)) { unconfirmed.set(link.id, Date.now()); changed(link.id); }
    throw new Unreachable("unknown");
  }
  if (unconfirmed.delete(link.id)) changed(link.id);
  if (state === "refused" || state === "ended") { stopped(link.id, state === "refused" ? "refused" : "ended"); return null; }
  if (!r.data || (state !== "waiting" && state !== "active")) throw new Unreachable(typeof state === "string" ? state : "answer");
  return r.data;
}
/** An answer signed by another card than the one pinned: kept for the owner to see (once per key), nothing else. */
function mismatch(id: string, card: mc.Card) {
  change((t) => {
    const l = t.link(id);
    if (!l || !live(l) || l.mismatch?.sign === card.sign) return;
    l.mismatch = { sign: card.sign, name: card.name, at: Date.now() };
    noticeAfter(t, l, `mismatch:${card.sign.slice(0, 12)}`, `${l.name}'s OS answered with a different key`, "Open Messages to look before anything else goes.");
    t.after.push(() => changed(l.id));
  });
}

// ── the caller's side: one held inbox request per link, and sending as soon as there's something ─────
type Carrier = { pulling: boolean; pushing: boolean; again: boolean; stop: boolean; backoff: number; idle: number; abort: AbortController; pushWait: number; pushAfter: number };
const carriers = new Map<string, Carrier>();
const carrierOf = (id: string) => {
  let c = carriers.get(id);
  if (!c) carriers.set(id, (c = { pulling: false, pushing: false, again: false, stop: false, backoff: 0, idle: 0, abort: new AbortController(), pushWait: 0, pushAfter: 0 }));
  return c;
};
/** A wait that ends early when the carrier stops, and lets go of what it listens to either way (a carrier lives as long
 *  as its link, and waits thousands of times: server/nap.ts). */
const nap = (ms: number, c: Carrier) => (c.stop ? Promise.resolve() : napFor(ms, c.abort.signal));
/** Work started in the background: whatever goes wrong in it (a file that can't be saved after the other OS answered)
 *  is said in the log, plainly, and never takes the OS down; the carry loop starts it again (every 10 s), and what it
 *  was saying is said again on the next call. */
function background(what: string, work: Promise<unknown>) {
  work.catch((e: any) => console.error(`[messages] ${what} stopped for now (${e instanceof ContentError ? e.message : "error"}); it'll be tried again.`));
}
function stopCarrier(id: string) {
  failing.delete(id);
  unconfirmed.delete(id);
  const c = carriers.get(id);
  if (!c) return;
  c.stop = true; c.abort.abort();
  carriers.delete(id);
}
// What was asked while Messages was on belongs to that time: switching off moves `era` on and stops `joining`, so a
// join, an owner's change or a background call that began before it finds out after every wait (a lookup, a body still
// on its way, the other OS's answer) and before every call and every commit, even when Messages is on again by then.
let joining = new AbortController(), era = 0;
type Turn = { era: number; signal: AbortSignal };
const turnNow = (): Turn => ({ era, signal: joining.signal });
const stillOn = (t: Turn) => t.era === era && !t.signal.aborted && features.on("messages");
const SWITCHED_OFF = "Messages was switched off, so nothing was changed.";
const stopAll = () => {
  stopFileSync();
  fileReplies.clear(); retryFiles.clear(); retryWait.clear();
  uploads.clear(); era++; networkRevision++; presence.clear(); contactPhotos.clear(); onlineAt=pulseAt=0;
  firstUndos.clear(); resumed.clear();
  stopRelayWake();
  for (const id of [...carriers.keys()]) stopCarrier(id);
  wakeAll();
  for (const stop of [...reading]) stop();
  joining.abort(); joining = new AbortController();
};
const callerLink = (id: string) => { const l = loadLinks().links.find((x) => x.id === id); return l && l.role === "caller" && live(l) && l.host ? l : null; };
/** Something to send, or a link to keep listening on: make sure it's being carried. */
export function kick(id: string) {
  if (!features.on("messages")) return;
  if (loadLinks().links.some(l=>l.id===id && l.handle)) return scheduleSync();
  const l = callerLink(id);
  if (!l) return;
  const c = carrierOf(id);
  if (l.albums && hasWindow(id)) nudgeFiles(id);
  if (!c.pulling) background("Listening to the other OS", pullLoop(id, c));
  if (l.state === "active" && loadOut(id).items.length) background("Sending to the other OS", pushLoop(id, c));
}

async function pullLoop(id: string, c: Carrier) {
  c.pulling = true;
  try {
    while (!c.stop && features.on("messages")) {
      try {
        const l = callerLink(id);
        if (!l) break;
        const next = await pullOnce(l, c);
        c.backoff = 0;
        reached(id);
        if (next === "stop") break;
        // the host answered at once with nothing new, or this OS can't take more yet: a wait before the next call
        if (typeof next === "number") await nap(next, c);
      } catch (e: any) {
        if (c.stop) break;
        if (e instanceof Unreachable) unreached(id);
        if (e instanceof ContentError && e.code === 503) console.error("[messages] a message couldn't be kept; it'll be asked for again.");
        c.backoff = Math.min(RETRY_MAX_MS, c.backoff ? c.backoff * 2 : 1000);
        await nap(c.backoff, c);
      }
    }
  } finally { c.pulling = false; }
}

/** What the host's inbox answered, rebuilt field by field: its queue's identity, and its items, places in order. */
function inboxItems(data: Record<string, any>) {
  const items: { seq: number; env: mc.Envelope | null }[] = [];
  if (data.state !== "active") return { q: null, items };
  const q = typeof data.q === "string" && mc.ID.test(data.q) ? data.q : null;
  if (!q || !Array.isArray(data.items) || data.items.length > INBOX_ITEMS * 2) throw new Unreachable("answer");
  let last = 0;
  for (const it of data.items) {
    if (!obj(it) || !posInt(it.seq) || it.seq <= last) throw new Unreachable("answer");
    items.push({ seq: it.seq, env: mc.envelopeOf(it.env) });
    last = it.seq;
  }
  return { q, items };
}

/** One held inbox call: what came is kept, said back, and sent on. "stop": the link stopped; a number: wait that long
 *  before the next call (the host answered at once with nothing new, or this OS can't take more yet); "more": go on. */
async function pullOnce(link: Link, c: Carrier): Promise<"more" | "stop" | number> {
  // what this OS couldn't open, said on every call until the host's answer shows it took it (its place, in its queue)
  const told = (link.refused ?? []).slice(0, REFUSED_MAX), sentFrom = link.cursor, sentQ = link.q, asked = Date.now();
  const r = await doorCall(targetOf(link), "/inbox", { albums: 1, undo: 1, reacts: 1, ...(sentQ && { q: sentQ }), after: sentFrom, wait: HOLD_S, state: link.state, box: myBox(), n: link.n, ...(told.length && { refused: told }) }, { ms: (HOLD_S + 15) * 1000, signal: c.abort.signal });
  if (c.stop) return "stop";
  const a = heard(link, r);
  if (!a) return "stop";
  const now = Date.now();
  // the host's queue: another one than this OS's place is in (the first answer, or the host came back from an older copy
  // of its data) and everything it has counts from its start; in the same one, what's past this OS's place
  const got = inboxItems(a), same = !!got.q && got.q === link.q;
  const from = same ? Math.max(link.cursor, posInt(a.floor) ? a.floor : 0) : 0;
  // the same limits as this OS's own door puts on what comes in (sendDoor): the folder's size, and the hour's allowance
  // on this link, and room to say what it couldn't open. What doesn't fit isn't taken: the place stays before it, and
  // it's asked for again once there's room.
  const all = got.items.filter((x) => x.seq > from);
  const roomToRefuse = Math.max(0, REFUSED_MAX - (same ? link.refused?.length ?? 0 : 0));
  // the folder's room, measured before anything is kept: each item's envelope as it came, in order, while it fits
  let fits = 0;
  for (let free = QUOTA - reservedUse(); fits < all.length; fits++) {
    const size = all[fits].env ? envBytes(all[fits].env!) : 0;
    if (size > free) break;
    free -= size;
  }
  const room = Math.min(fits, allowance(link.id), roomToRefuse);
  const items = all.slice(0, room);
  if (items.length) rate(link.id, items.length);
  const upTo = change((t) => {
    const l = t.link(link.id);
    if (!l || !live(l)) return null;
    adoptBox(t, l, a.box, a.n);
    if (a.state === "active" && l.state === "waiting") {
      l.state = "active"; l.acceptedAt = now;
      noticeAfter(t, l, "accepted", `${l.name} said yes`, "You can message each other now. Read the check words with them first.");
      t.after.push(() => changed(l.id));
    }
    if (a.state === "active") {
      if (!!l.undo !== (a.undo === 1)) { l.undo = a.undo === 1; t.after.push(() => changed(l.id)); }
      if (!!l.reacts !== (a.reacts === 1)) { l.reacts = a.reacts === 1; t.after.push(() => changed(l.id)); }
      if (!!l.albums !== (a.albums === 1)) { l.albums = a.albums === 1; t.after.push(() => changed(l.id)); }
      if (got.q !== l.q) {
        // another queue: the host's first answer, or the host came back from an older copy of its data (its thread says
        // so, and so does this one); nothing said about the old queue counts in it
        if (l.q) gapIn(t, l, "theirs", now);
        l.q = got.q!; l.cursor = 0; l.refused = [];
      } else if (posInt(a.floor) && a.floor > l.cursor) {
        // behind what the host already knows this OS took (it came back from an older copy of its data): what was in
        // between can't be had again, and the thread says so once
        gapIn(t, l, "mine", now);
        l.cursor = a.floor; l.refused = [];
      }
      // refusals said in this queue whose place the host's answer shows taken: done (only those)
      if (told.length && sentQ === l.q && posInt(a.floor)) l.refused = (l.refused ?? []).filter((x) => !(x.seq <= a.floor && told.some((y) => y.seq === x.seq)));
    }
    // the host's answer says where things stand: where this thread stood at start isn't needed any more (cleared last,
    // after anything this change put in the thread)
    const settled = () => { if (a.state === "active") delete l.mark; };
    if (!items.length) { settled(); return null; }
    const delivered: string[] = [];
    for (const it of items) {
      if (it.seq <= l.cursor) continue;
      const got = it.env ? receive(t, l, it.env, now, delivered) : drop(t, "shape");
      if (got.got === "dropped") (l.refused ??= []).push({ seq: it.seq, why: got.why! });
      l.cursor = it.seq;
    }
    if (delivered.length) receipt(t, l, "delivered", delivered, now);
    settled();
    return l.cursor;
  });
  if (upTo !== null) background("Telling the other OS what came in", ackNow(link.id));
  const after = callerLink(link.id);
  if (after?.state === "active" && loadOut(link.id).items.length) background("Sending to the other OS", pushLoop(link.id, c));
  if (!after) return "stop";
  if (after.albums && (a.filesWaiting || hasWindow(link.id))) nudgeFiles(link.id);
  // couldn't take all of it: wait for room (the hour's allowance frees as its oldest go; the folder, a while)
  if (items.length < all.length) { c.idle = 0; return fits < all.length ? RETRY_MAX_MS : Math.max(1000, freeIn(link.id)); }
  // an answer at once with nothing new (no messages, no change of where things stand): the next call waits, longer each
  // time it happens again (a host that won't hold the call mustn't be asked over and over)
  const moved = items.length > 0 || after.state !== link.state || after.cursor !== sentFrom || told.length > 0;
  if (!moved && Date.now() - asked < 2000) { c.idle = Math.min(RETRY_MAX_MS, c.idle ? c.idle * 2 : 1000); return c.idle; }
  c.idle = 0;
  return "more";
}
/** Say at once what was taken and what couldn't be opened (best effort: the next inbox call says the same). */
async function ackNow(id: string) {
  const l = callerLink(id);
  if (!l) return;
  const told = (l.refused ?? []).slice(0, REFUSED_MAX), q = l.q;
  if (!q) return;
  const r = await doorCall(targetOf(l), "/ack", { q, upTo: l.cursor, box: myBox(), n: l.n, ...(told.length && { refused: told }) }, { signal: carriers.get(id)?.abort.signal }).catch(() => null);
  // (refusals taken only when the answer shows their place taken in the same queue, as on an inbox call)
  if (r?.signed && r.status === 200 && told.length && r.data?.q === q && posInt(r.data?.floor)) {
    const floor = r.data!.floor as number;
    change((t) => { const x = t.link(id); if (x && x.q === q) x.refused = (x.refused ?? []).filter((y) => !(y.seq <= floor && told.some((z) => z.seq === y.seq))); });
  }
}

async function pushLoop(id: string, c: Carrier) {
  if (c.pushing) { c.again = true; return; }
  // a send that made no progress waits before the next one: 2 s, then twice as long each time, up to a minute
  if (Date.now() < c.pushAfter) return;
  c.pushing = true;
  try {
    do {
      c.again = false;
      while (!c.stop && features.on("messages")) {
        const l = callerLink(id);
        if (!l || l.state !== "active") break;
        const batch: OutItem[] = [];
        let size = 0;
        for (const o of loadOut(id).items) {
          if (!o.env || batch.length >= BATCH || (batch.length && size + o.bytes > BATCH_BYTES)) break;
          batch.push(o); size += o.bytes;
        }
        if (!batch.length) break;
        if (!(await pushBatch(l, batch, c))) break;
        c.pushWait = 0;
      }
    } while (c.again && !c.stop);
  } catch {
    // tried again by the carry loop, or the next pull, once the wait is over
    c.pushWait = Math.min(Math.max(RETRY_MAX_MS, 60_000), c.pushWait ? c.pushWait * 2 : 2000);
    c.pushAfter = Date.now() + c.pushWait;
  } finally { c.pushing = false; }
}

async function pushBatch(link: Link, batch: OutItem[], c: Carrier): Promise<boolean> {
  for (const o of batch) handed(link.id, o.target ?? o.msg);
  const r = await doorCall(targetOf(link), "/send", { box: myBox(), n: link.n, envs: batch.map((o) => o.env!) }, { signal: c.abort.signal });
  const data = heard(link, r);
  if (!data) return false;
  // the answer must be about exactly this batch, in order: anything else is no progress (tried again later)
  const results = Array.isArray(data.results) ? data.results : null;
  if (r.status !== 200 || data.state !== "active" || !results || results.length !== batch.length
    || !results.every((x: unknown, i: number) => obj(x) && x.id === batch[i].msg && typeof x.ok === "boolean")) throw new Unreachable("answer");
  const now = Date.now();
  change((t) => {
    const l = t.link(link.id);
    if (!l) return;
    adoptBox(t, l, data.box, data.n);
    const out = t.out(l.id), sentNow = new Set(batch.map((b) => b.msg));
    out.items = out.items.filter((o) => !sentNow.has(o.msg));
    out.bytes = out.items.reduce((n, o) => n + o.bytes, 0);
    settledUndo(t,l,batch);
    batch.forEach((o, i) => sent(t, l, o.msg, o.kind, results[i].ok, now, results[i].why));
  });
  return true;
}

/** The host said, signed, that the link is over (said no, removed this OS, or doesn't know the link any more). */
function stopped(id: string, how: "refused" | "ended") {
  change((t) => {
    const l = t.link(id);
    if (!l || !live(l)) return;
    const was = l.state;
    end(t, l, how === "refused" || was === "waiting" ? "refused" : "ended", Date.now());
    if (l.state === "refused") noticeAfter(t, l, "refused", `${l.name} said no`, "The link wasn't made.");
    else noticeAfter(t, l, "ended", `${l.name} removed you`, "Messages with them have stopped.");
  });
}
/** The owner looked at a different key from the other OS and says stop: the link ends as "their key changed". */
export function keyChanged(id: string, input: any) {
  if (input?.confirm !== true) throw bad("Say confirm: true to stop this link.");
  return change((t) => {
    const l = linkFor(t, id);
    if (!l.mismatch) throw bad(`${l.name}'s OS hasn't answered with another key.`, 409);
    if (live(l)) end(t, l, "keyChanged", Date.now());
    delete l.mismatch;
    return { person: personView(l, t) };
  });
}

// ── the loops: carrying, and the minute's sweep ──────────
function carry() {
  let n = 0;
  for (const l of loadLinks().links) {
    if(l.handle) continue;
    tellAway(l);
    if (l.role === "caller" && live(l)) { kick(l.id); n++; }
    if (l.tell) { background("Telling the other OS about a removal", tellRemoved(l.id)); n++; }
  }
  return n ? `${n} link${n === 1 ? "" : "s"} carried` : "no links to carry";
}
function sweep() {
  // (it runs while Messages is switched off too: a locked note runs out on time whatever the switch says. Off, it only
  // wipes; it makes no new key and sends nothing. An OS that never used Messages has nothing to read.)
  const now = Date.now(), on = features.on("messages");
  if (!on && !hasIdentity()) return "Messages isn't set up";
  if(on) void retryRevocation();
  sweepAlbums(now);
  if (!checkedOrphans) {
    checkedOrphans = true;
    try { sweepOrphans(); }
    catch { console.error("[messages] Couldn’t check all saved files. Kept the remaining copies."); }
  }
  for(const [key,u] of uploads) if(Date.now()-u.at>600000) uploads.delete(key);
  const rotated = on && rotate(now);
  let expired = 0;
  change((t) => {
    // invites: a used or ran-out one is kept a week, then forgotten
    t.links.invites = t.links.invites.filter((i) => Math.max(i.expiresAt, i.usedAt ?? 0) > now - 7 * DAY);
    // what a host kept of a forgotten link (to tell its caller it ended) goes after FORGOTTEN_KEEP
    t.links.links = t.links.links.filter((l) => !(l.forgotten && l.role === "host" && !l.tell && (l.endedAt ?? now) < now - FORGOTTEN_KEEP));
    for (const l of t.links.links) {
      if (l.unseenUndo) expireUnseen(t, l, now);
      if (!live(l)) continue;
      // locked notes that came in and ran out of time: wiped
      const locked = t.locked(l.id);
      for (const [id, note] of Object.entries(locked.notes)) {
        if (note.expiresAt > now || locked.filing?.[id]) continue; // (one being saved: when that ends)
        delete locked.notes[id];
        const it = itemOf(t, l, id, (i) => i.dir === "in" && i.kind === "locked");
        if (it?.locked) { it.locked.state = "expired"; it.locked.opensLeft = 0; }
        expired++;
        t.after.push(() => changed(l.id));
      }
      expired += ranOut(t, l, now);
      // what came in more than 30 days ago can't come again (it'd be refused as too old), so its id can go
      const b = t.book(l.id);
      for (const [id, at] of Object.entries(b.seen)) if (at < now - MAX_AGE - FUTURE) delete b.seen[id];
      if (on && l.pendingUndo) retryUndos(t, l, now);
      if (rotated) keyMoved(t, l, now);
    }
  });
  const finished = finishHandoffs();
  void settleFilings();
  return `${expired ? `${expired} locked note${expired === 1 ? "" : "s"} wiped` : "nothing to wipe"}${rotated ? ", a new box key" : ""}${finished ? `, ${finished} save${finished === 1 ? "" : "s"} to the Vault finished` : ""}`;
}

// ── what the owner does ──────────────────────────────────
function linkFor(t: Tx | null, id: string): Link {
  const l = (t ? t.links : loadLinks()).links.find((x) => x.id === id);
  if (!l || l.forgotten) throw sendBad("destination", "That person couldn't be found.", 404);
  return l;
}
function activeLink(t: Tx, id: string): Link {
  const l = linkFor(t, id);
  if (l.handle) requireOnline();
  if (l.state === "asked") throw sendBad("destination", `Say yes to ${l.name} first.`, 409);
  if (l.state === "waiting") throw sendBad("destination", `${l.name} hasn't said yes yet.`, 409);
  if (!live(l)) throw sendBad("destination", `Messages with ${l.name} have stopped.`, 409);
  return l;
}

/** Whether an address is on the owner's own network: this machine, a private LAN range, a tailnet (100.64.0.0/10,
 *  *.ts.net), a .local / .lan name, or a name that resolves only to such addresses. Null: the name didn't resolve. */
async function ownNetwork(url: URL): Promise<boolean | null> {
  if (LOOKUP_MS) await new Promise((r) => setTimeout(r, LOOKUP_MS));
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isLocalHostname(host)) return true;
  if (isIP(host)) return ownNetworkIp(host);
  try {
    const found = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, fail) => setTimeout(() => fail(new Error("slow")), 3_000).unref()),
    ]);
    return found.length ? found.every((a) => ownNetworkIp(a.address)) : null;
  } catch { return null; }
}
const NOT_HTTPS = "An address on the internet must start with https://. Plain http:// is only for this computer, your home network or your tailnet.";

/** A new box key of this OS's, said to everyone it's linked with (sealed; every call carries it too). */
function announceBox(now: number) {
  change((t) => { for (const l of t.links.links) keyMoved(t, l, now); });
}
/** A new box key always moves a live link's counter, so every call and answer after it carries one past what the other
 *  OS last took and the key is taken (newerBox). An active link says so sealed too (a control, which moves it); one still
 *  asked or waiting has no sealed messages yet, so its counter moves alone, and the key goes on its next call or answer.
 *  A link that stopped is left alone. */
function keyMoved(t: Tx, l: Link, now: number) {
  if (!live(l)) return;
  if (l.state === "active" && queue(t, l, "control", { what: "box", box: myBox() }, now, { quiet: true })) return;
  l.n += 1;
}

export async function makeInvite(input: any, turn = turnNow()) {
  requireAccountReady();
  const generation = accountGeneration;
  const given = typeof input?.url === "string" && input.url.trim() ? input.url : config.projects.shareBaseUrl;
  if (!given) throw bad("Say where your OS answers: the address the other person's OS can reach.");
  let origin: URL;
  try { origin = remoteOrigin(given); } catch { throw bad("That address can't be used for Messages. Give the address the other person's OS can reach yours on."); }
  const own = await ownNetwork(origin);
  if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
  if (origin.protocol === "http:" && own !== true) throw bad(NOT_HTTPS);
  requireAccountReady(generation);
  const now = Date.now(), token = randomBytes(32);
  return change((t) => {
    if (t.links.invites.filter((i) => !i.usedAt && i.expiresAt > now).length >= INVITES_OPEN) throw bad(`You have ${INVITES_OPEN} invites nobody has used yet. Cancel one first.`, 409);
    const invite: Invite = { id: mc.newId(12), hash: createHash("sha256").update(token).digest("hex"), url: origin.origin, createdAt: now, expiresAt: now + INVITE_MS };
    t.links.invites.push(invite);
    const code = INVITE_PREFIX + Buffer.from(JSON.stringify({ v: 1, url: origin.origin, token: mc.b64u(token), card: myCard() })).toString("base64url");
    return { code, invite: { id: invite.id, url: invite.url, createdAt: invite.createdAt, expiresAt: invite.expiresAt, used: false } };
  });
}
export function cancelInvite(id: string) {
  return change((t) => {
    const at = t.links.invites.findIndex((i) => i.id === id);
    if (at < 0) throw bad("That invite couldn't be found.", 404);
    t.links.invites.splice(at, 1);
    return { ok: true };
  });
}

/** An invite as pasted: its address (fenced), its token and the card in it, each checked. */
function readInvite(code: unknown) {
  const text = typeof code === "string" ? code.trim() : "";
  const wrong = () => bad("That doesn't look like a whole Messages invite. Copy it again, all of it.");
  if (!text.startsWith(INVITE_PREFIX) || text.length > 4000) throw wrong();
  let v: any;
  try { v = JSON.parse(mc.unb64u(text.slice(INVITE_PREFIX.length)).toString("utf8")); } catch { throw wrong(); }
  if (!obj(v) || v.v !== 1 || Object.keys(v).length !== 4) throw wrong();
  const card = cardOf(v.card);
  let token: Buffer;
  try { token = mc.unb64u(v.token, 32); } catch { throw wrong(); }
  if (!card) throw wrong();
  let origin: URL;
  try { origin = remoteOrigin(v.url); } catch { throw bad("That invite's address is one this OS never calls. Ask for an invite with another address."); }
  return { origin, url: origin.origin, host: origin.host, token: mc.b64u(token), card };
}

export async function joinInvite(input: any, turn = turnNow()) {
  const inv = readInvite(input?.code);
  const generation = accountGeneration;
  const available = () => {
    requireAccountReady(generation);
    if (isBlocked(inv.card.sign)) throw bad("Unblock this person first.", 409);
  };
  available();
  identity();
  if (inv.card.sign === identity().sign.pub) throw bad("That's your own invite. Send it to the other person instead.");
  const already = loadLinks().links.find((l) => live(l) && l.sign === inv.card.sign);
  if (already) throw bad(`You're already linked with ${already.name}.`, 409);
  const off = () => bad("Messages was switched off, so nothing was linked.", 409);
  const own = await ownNetwork(inv.origin);
  if (!stillOn(turn)) throw off();
  if (inv.origin.protocol === "http:" && own !== true) throw bad(NOT_HTTPS);
  // an address on the owner's own network (this machine, the LAN, the tailnet) only with a deliberate yes: an invite is
  // pasted from somewhere else, and it mustn't quietly point this OS at something of the owner's own. The yes names the
  // very address it was asked about (a yes given for one invite never carries over to another)
  if (own === true && input?.local !== inv.host) {
    throw bad(`This invite points at an address on your own network: ${inv.host}. Only continue if you expect that.`, 409, { confirm: "local", host: inv.host });
  }
  // its own box key fresh before it goes (a key a week or more old isn't taken on a first knock)
  if (rotate(Date.now())) announceBox(Date.now());
  if (!stillOn(turn)) throw off();
  let r: Answer;
  available();
  try { r = await doorCall({ origin: inv.url, link: null, pin: inv.card.sign, local: own === true }, "/link", { token: inv.token, card: myCard(), box: myBox() }, { signal: turn.signal }); }
  catch (e) {
    if (!stillOn(turn)) throw off();
    const why = (e as Error).message;
    if (why === "redirect") throw bad(`${inv.host} sent this OS to a different address, so nothing was sent on. Ask for an invite with the exact address.`, 502);
    if (why === "fence") throw bad(`${inv.host} is an address this OS never calls.`, 400);
    throw bad(`Can't reach ${inv.host}. ${CANT_LINK}`, 502);
  }
  // the invite's card is the one the other person handed over: the door must answer signed by that very key
  if (!r.signed) {
    if (r.other) throw bad("That OS answered with a different key than the invite carries. Don't link; ask for a new invite.", 409);
    if (r.status === 404) throw bad(`${inv.host} answered, but Messages isn't switched on there.`, 502);
    throw bad(`${inv.host} answered with something this OS can't use.`, 502);
  }
  const d = r.data;
  if (r.status !== 200) throw bad(theirError(d, `${inv.host} didn't take the invite.`), r.status === 429 ? 429 : 400);
  const linkId = typeof d?.link === "string" && mc.ID.test(d.link) ? d.link : null;
  const box = mc.boxKeyOf(d?.box, inv.card.sign), now = Date.now();
  if (!d || !linkId || !box || !boxFresh(box, now) || (d.state !== "waiting" && d.state !== "active")) throw bad(`${inv.host} answered with something this OS can't use.`, 502);
  if (!stillOn(turn)) throw off();
  available();
  const link = change((t) => {
    if (t.links.links.some((l) => l.id === linkId)) throw bad("That link is already here.", 409);
    const l: Link = {
      id: linkId, role: "caller", state: d.state === "active" ? "active" : "waiting", name: inv.card.name, sign: inv.card.sign, fp: mc.fp(inv.card.sign), boxes: [box],
      checked: false, host: inv.url, ...(own === true && { local: true }), n: 0, theirReceipts: true, cursor: 0, createdAt: now, ...(d.state === "active" && { acceptedAt: now }),
    };
    t.links.links.push(l);
    t.after.push(() => { changed(l.id); kick(l.id); });
    return l;
  });
  return { person: personView(link) };
}

export function decide(id: string, yes: boolean) {
  const now = Date.now();
  return change((t) => {
    const l = linkFor(t, id);
    if (l.state !== "asked") throw bad(yes ? "There's nothing to say yes to." : "There's nothing to say no to.", 409);
    if(l.handle){
      l.pendingDecision=yes?"active":"closed";
      // Only an incoming search request goes through this approval. Existing active links keep their behavior.
      if (yes && t.links.network?.safety) l.coverPictures = !t.links.links.some(x => x.sign === l.sign && x.coverPictures === false);
      if(yes) queue(t,l,"control",{what:"receipts",on:t.links.settings.receipts},now,{quiet:true});
      t.after.push(scheduleSync);
    }
    if (yes) { l.state = "active"; l.acceptedAt = now; } else { end(t, l, "refused", now); }
    t.after.push(() => { wake(l.id); changed(l.id); });
    return { person: personView(l, t) };
  });
}

export function checkWords(id: string) {
  const l = linkFor(null, id);
  return { words: mc.checkWords(mc.fingerprint(identity().sign.pub), mc.fingerprint(l.sign)), checked: l.checked, checkedAt: l.checkedAt ?? null };
}
export function confirmWords(id: string, input: any) {
  if (input?.match !== true) throw bad("Press They match only when all twelve words are the same on both screens.");
  return change((t) => {
    const l = linkFor(t, id);
    if (!live(l)) throw bad(`Messages with ${l.name} have stopped.`, 409);
    l.checked = true; l.checkedAt = Date.now();
    t.after.push(() => changed(l.id));
    return { person: personView(l, t) };
  });
}

/** An item's state as it goes into the queue: queued, and waiting for their OS to come back when it does. */
const queued = (q: { waiting?: true }): NonNullable<Item["out"]> => (q.waiting ? { state: "queued", waiting: true } : { state: "queued" });

// The operating system that accepted the original owns the clock. Both times
// are authenticated sender times, so no receiver-clock allowance extends the
// window. Allow a small backwards correction only when comparing signed times.
const UNDO_WINDOW = 2 * MIN, UNDO_SKEW = 5000;
// Signed times are whatever the sender says they are. This OS's own clock
// bounds how long a message it already holds stays removable, so a command
// signed today with an old date cannot reach back into the thread. The hour
// covers a restart or an outage between getting the message and its removal.
const UNDO_LATE = forTest("BWOS_UNDO_LATE") || UNDO_WINDOW + HOUR;
type UndoKind = "text" | "file" | "album";
type Command = { msg: string; sent: number; issued: number; request: string; original: UndoKind };
type Removal = Command & { local?: boolean; applied?: boolean };
type Retry = { next: number; delay: number; box?: string; heard?: number; answer?: true };
type Guard = { dir: Item["dir"]; undo: Removal; unseen?: true };
type Markers = { v: 1; link: string; peer: string; owner: string; revision: number; entries: Guard[] };
const undoName = (link: string) => "undo-" + hash([link]) + ".json";
const undoKind = (i: Item): UndoKind | undefined => i.kind === "text" ? "text" :
  i.kind === "share" && i.share?.kind === "file" ? i.album ? "album" : "file" : undefined;

// A queued mark alone is not proof. Lose the proof before the first byte
// can leave (including a partial legacy upload), on restart and on expiry.
const unhanded = new Map<string, number>();
function rememberQueued(link: string, msg: string) {
  const now = Date.now();
  for (const [key, until] of unhanded) if (until <= now) unhanded.delete(key);
  unhanded.set(link + "/" + msg, now + UNDO_WINDOW);
}
function handed(link: string, msg: string) {
  if (unhanded.delete(link + "/" + msg) && !loadLinks().links.find(l => l.id === link)?.undo) changed(link);
}
function eligibility(l: Link, i: Item | null, now: number, fresh = false): UndoRefusal | undefined {
  if (l.mismatch || l.state === "keyChanged" || unconfirmed.has(l.id)) return "identity";
  if (!albumActive(l) || !i) return "destination";
  if (i.dir !== "out") return "wrong-side";
  if (!undoKind(i)) return "restricted";
  if (now < i.at || now >= i.at + UNDO_WINDOW) return "expired";
  if (!l.undo && !(i.out?.state === "queued" && (fresh || unhanded.has(l.id + "/" + i.id)))) return "unsupported";
}
// Only the uninterrupted first attempt can say "taking-back". A restart,
// outage or first handoff ends that attempt, even if a retry is queued.
const firstUndos = new Map<string, Set<string>>();
function settledUndo(t: Tx, l: Link, batch: OutItem[]) {
  for (const o of batch) if (o.urgent && o.target) t.after.push(() => {
    if (firstUndos.get(l.id)?.delete(o.target!)) changed(l.id);
  });
}
const reachable = (l: Link) => l.handle ? networkView().connected : !awayOf(l);
function undoView(i: Item, l?: Link, fresh = false): UndoView {
  if (i.undo) {
    if (i.undo.applied) return { state: "taken-back" };
    if (!l) return { state: "waiting" };
    if (Date.now() - i.undo.issued > MAX_AGE) return { state: "failed", reason: "expired" };
    if (!albumActive(l)) return { state: "failed", reason: l.mismatch || l.state === "keyChanged" || unconfirmed.has(l.id) ? "identity" : "destination" };
    const first = firstUndos.get(l.id);
    if (!reachable(l)) first?.delete(i.id);
    return { state: fresh || first?.has(i.id) ? "taking-back" : "waiting" };
  }
  const reason = l ? eligibility(l, i, Date.now(), fresh) : "destination";
  return reason ? { state: "failed", reason } : { state: "available", until: i.at + UNDO_WINDOW, local: !l?.undo };
}
function markersFor(t: Tx, l: Link): Markers {
  const name = undoName(l.id);
  let file = t.files.get(name) as Markers | undefined;
  if (!file) {
    file = readJson(name) as Markers | undefined ?? {
      v: 1, link: l.id, peer: l.fp, owner: myFp(), revision: l.undoRevision ?? 0, entries: [],
    };
    t.files.set(name, file);
  }
  return file;
}
function keepGuard(t: Tx, l: Link, row: Item) {
  const file = markersFor(t,l);
  const entry: Guard = { dir: row.dir, undo: row.undo!, ...(l.unseenUndo?.[row.id] && { unseen: true as const }) };
  const index = file.entries.findIndex(g => g.undo.msg === row.id);
  if (index < 0) file.entries.push(entry);
  else file.entries[index] = entry;
  // A live refresh may cover only the newest page. Also invalidate
  // cached media from older pages, with a bounded list of changed ids.
  file.revision = l.undoRevision = Math.max(file.revision, l.undoRevision ?? 0) + 1;
  l.undoIds = [...(l.undoIds ?? []).slice(-127), row.id];
  t.after.push(() => changed(l.id));
}

// Only placeholders created without a row or a staged album are temporary.
// Retain sequence numbers on surviving pages so old cursors stay valid.
function expireUnseen(t: Tx, l: Link, now: number) {
  const gone = new Set(Object.entries(l.unseenUndo ?? {}).filter(([,at]) => at < now - MAX_AGE - UNDO_WINDOW).map(([id]) => id));
  if (!gone.size) return;
  const file = markersFor(t,l), b = t.book(l.id);
  file.entries = file.entries.filter(g => !gone.has(g.undo.msg));
  const keep = (i: Item) => !gone.has(i.id) || !i.undo || i.dir !== "in";
  b.items = b.items.filter(keep);
  const at = { ...archiveIndex(t,l.id,b) };
  const pages = new Set<number>();
  for (const msg of gone) {
    if (Object.hasOwn(at,msg)) { pages.add(at[msg]); delete at[msg]; }
    delete b.seen[msg];
    delete l.unseenUndo![msg];
    delete l.pendingUndo?.[msg];
  }
  if (!Object.keys(l.unseenUndo!).length) delete l.unseenUndo;
  if (pages.size) {
    b.older = b.older.filter(o => {
      if (!pages.has(o.n)) return true;
      const page = archivePage(t,l.id,o.n);
      page.items = page.items.filter(keep);
      t.files.set(olderName(l.id,o.n), page.items.length ? page : null);
      if (!page.items.length) return false;
      o.first = page.items[0].seq; o.last = page.items.at(-1)!.seq; o.count = page.items.length;
      return true;
    });
    t.files.set(indexName(l.id), b.older.length ? { v: 1, pages: b.older.length, at } : null);
  }
  if (!b.items.length && b.older.length) {
    // Keep the mailbox's last row in the live book.
    const last = b.older.pop()!;
    b.items = archivePage(t,l.id,last.n).items;
    for (const item of b.items) delete at[item.id];
    t.files.set(olderName(l.id,last.n),null);
    t.files.set(indexName(l.id), b.older.length ? { v: 1, pages: b.older.length, at } : null);
  }
  const out = t.out(l.id);
  out.items = out.items.filter(o => !(o.urgent && o.target && gone.has(o.target)));
  out.bytes = out.items.reduce((n,o) => n + o.bytes, 0);
  file.revision = l.undoRevision = Math.max(file.revision,l.undoRevision ?? 0) + 1;
  delete l.undoIds;
  t.after.push(() => changed(l.id));
}
function redact(t: Tx, l: Link, row: Item, undo: Removal) {
  const { id, dir, seq, got, at, operation } = row;
  if (dir === "out") {
    const out = t.out(l.id);
    out.items = out.items.filter(o => o.msg !== id && !(o.kind === "media" && o.target === id));
    out.bytes = out.items.reduce((n, o) => n + o.bytes, 0);
    t.after.push(() => unhanded.delete(l.id + "/" + id));
  }
  const list = (t.files.get(ALBUMS) as Album[] | undefined) ?? jobs();
  const matching = list.filter(a => a.link === l.id && a.msg === id && a.stage === (dir === "in" ? "receive" : "send"));
  if (matching.length) t.files.set(ALBUMS, list.filter(a => !matching.includes(a)));
  const slots = [...new Map([...(row.album ?? []), ...matching.flatMap(a => a.files)].map(f => [f.local, f])).values()];
  for (const f of slots) { t.released.add(blob(f.local)); t.released.add(thumb(f.local)); }
  t.after.push(() => {
    if (fileReplies.get(l.id)?.msg === id) fileReplies.delete(l.id);
    eraseSlots(slots);
    if (matching.length) { retryFiles.delete(l.id); retryWait.delete(l.id); nudgeFiles(l.id); }
  });
  if (undo.original === "file" || undoKind(row) === "file") {
    // Before the manifest arrives only the authenticated part number is known.
    for (let n = 0; n * PART < (row.share?.size ?? MEDIA_MAX); n++) {
      const name = mediaName(l.id, dir, id, n);
      if (t.files.has(name) || disk.size(name)) t.files.set(name, null);
    }
  }
  if (row.text) {
    const kept = (t.files.get(PREVIEWS) as {items: Record<string, KeptPreview>} | undefined)?.items ?? loadPreviews();
    for (const url of linksIn(row.text)) if (Object.hasOwn(kept, url)) {
      delete kept[url];
      t.files.set(PREVIEWS, { v: 1, items: kept });
    }
  }
  if (dir === "out" && (undo.original === "album" || row.album) && !operation) {
    // Upgrade case: earlier album receipts saved a complete display row.
    for (const name of disk.names().filter(n => n.startsWith(receiptPrefix(l.id)))) {
      const file = (t.files.get(name) ?? readJson(name)) as any;
      for (const entry of Object.values<any>(file.entries)) if (!entry.msg && entry.result?.item?.id === id) {
        entry.result = { status: "accepted", msg: id };
        t.files.set(name, file);
      }
    }
  }
  for (const k of Object.keys(row)) Reflect.deleteProperty(row, k);
  Object.assign(row, { id, dir, seq, got, at, operation, kind: "text", text: "Message taken back", undo });
  keepGuard(t, l, row);
}

function undoEnvelopeId(l: Link, fields: Record<string, unknown>, box: string) {
  return hash([l.id, fields.msg, fields.request, fields.what, box]);
}
function carryUndo(t: Tx, l: Link, u: Command, answer: boolean, now: number, owner = false) {
  const { request, sent, issued, msg, original } = u;
  const fields = { what: answer ? "applied" : "undo", msg, sent, issued, request, original };
  return queue(t,l,"control",fields,now,{
    quiet: !owner, id: undoEnvelopeId(l,fields,l.boxes.at(-1)?.id ?? ""),
  });
}
// A signed contact after an outage also counts, even with an empty direct inbox.
const resumed = new Map<string, number>();
const heardAt = (l: Link) => Math.max(l.lastHeard ?? 0, resumed.get(l.id) ?? 0);
function retryAfter(l: Link, now: number, delay = MIN): Retry {
  return { next: now + delay, delay, box: l.boxes.at(-1)?.id, heard: heardAt(l) };
}
function retryUndos(t: Tx, l: Link, now: number) {
  if (!albumActive(l)) return;
  const queued = new Set(t.out(l.id).items.filter(o => o.urgent).map(o => o.target));
  for (const [msg, last] of Object.entries(l.pendingUndo ?? {})) {
    const retry = typeof last === "number" ? retryAfter(l,last) : last;
    const reset = retry.box !== l.boxes.at(-1)?.id || (retry.heard ?? 0) < heardAt(l);
    if (queued.has(msg) || (!reset && now < retry.next) || (!l.undo && !retry.answer)) continue;
    const row = itemOf(t,l,msg,i => i.dir === (retry.answer ? "in" : "out"));
    if (!row?.undo || (!retry.answer && row.undo.applied) || now - row.undo.issued > MAX_AGE) {
      delete l.pendingUndo![msg];
      continue;
    }
    if (!carryUndo(t,l,row.undo,!!retry.answer,now)) break;
    if (retry.answer) delete l.pendingUndo![msg];
    else l.pendingUndo![msg] = retryAfter(l,now,reset ? MIN : Math.min(retry.delay * 2,6 * HOUR));
  }
}
function takeUndo(t: Tx, l: Link, m: Record<string, any>, now: number) {
  const { msg, sent, issued, request, original } = m;
  if (!albumActive(l) || typeof msg !== "string" || !mc.ID.test(msg) || typeof request !== "string" ||
      !mc.ID.test(request) || !posInt(sent) || !posInt(issued) || !["text", "file", "album"].includes(original) ||
      issued < sent - UNDO_SKEW || issued >= sent + UNDO_WINDOW || issued > now + SKEW) return false;
  const cmd: Command = { msg, sent, issued, request, original };
  let row = itemOf(t, l, msg, () => true);
  const prior = row?.undo;
  if (prior && (prior.sent !== sent || prior.issued !== issued || prior.request !== request || prior.original !== original)) return false;
  if (m.what === "applied") {
    if (!row || row.dir !== "out" || !prior || prior.local) return false;
    if (prior.applied) return true;
    prior.applied = true;
    t.after.push(() => firstUndos.get(l.id)?.delete(msg));
    delete l.pendingUndo?.[msg];
    keepGuard(t, l, row);
    return true;
  }
  if (sent < now - MAX_AGE - UNDO_WINDOW || issued > m.at + UNDO_SKEW) return false;
  if (row && (row.dir !== "in" || (!prior && (row.at !== sent || undoKind(row) !== original)))) return false;
  if (row && !prior && (!posInt(row.got) || now > row.got + UNDO_LATE)) return false;
  if (!prior) {
    const staging = ((t.files.get(ALBUMS) as Album[] | undefined) ?? jobs()).find(a => a.link === l.id && a.msg === msg);
    if (staging && (staging.stage !== "receive" || original !== "album" || staging.at !== sent)) return false;
    // A staged album taken back before it finished is not counted as unseen: it gives a peer nothing a real
    // one-byte message taken back would not (both leave one content-free row, and room for them is the quota's).
    if (!row && !staging) {
      if (l.unseenUndo) expireUnseen(t,l,now);
      if (Object.keys(l.unseenUndo ?? {}).length >= 64) return false;
      (l.unseenUndo ??= {})[msg] = sent;
    }
    row ??= addItem(t, l, { id: msg, dir: "in", at: sent, kind: "text" });
    redact(t, l, row, { ...cmd, applied: true });
    t.book(l.id).seen[msg] = sent;
  }
  if (!t.out(l.id).items.some(o => o.urgent && o.target === msg)) {
    if (carryUndo(t,l,cmd,true,now)) delete l.pendingUndo?.[msg];
    else (l.pendingUndo ??= {})[msg] ??= { ...retryAfter(l,now,0), answer: true };
  }
  return true;
}

// Restoration of the Messages folder must not roll back a removal. These
// content-free facts use the same write-ahead journal, but an independently
// protected directory. Reconcile before returning even the first disk read.
function restoreUndos() {
  guards.dropTemps();
  // Upgrade the original per-message files in the same journal, without
  // copying the old send operation or its input digest into the new file.
  const byLink = new Map<string, { file: Markers; legacy: Map<string, Guard> }>();
  for (const name of guards.names()) {
    if (!/^undo-[a-f0-9]{64}\.json$/.test(name)) continue;
    const raw = readJson(name);
    if (!obj(raw) || typeof raw.link !== "string" || !mc.ID.test(raw.link) ||
        typeof raw.peer !== "string" || !mc.ID.test(raw.peer) || typeof raw.owner !== "string" || !mc.ID.test(raw.owner))
      throw bad(UNREADABLE,503);
    const legacy = name !== undoName(raw.link);
    const entries = legacy ? [raw] : raw.entries;
    if (!Array.isArray(entries) || (!legacy && (raw.v !== 1 || !Number.isSafeInteger(raw.revision) || raw.revision < 0)))
      throw bad(UNREADABLE,503);
    for (const g of entries) {
      const u = g?.undo;
      if (!u || typeof u.msg !== "string" || !mc.ID.test(u.msg) || typeof u.request !== "string" || !mc.ID.test(u.request) ||
          !posInt(u.sent) || !posInt(u.issued) || (g.unseen !== undefined && (g.unseen !== true || g.dir !== "in")) ||
          !["text","file","album"].includes(u.original) || !["in","out"].includes(g.dir) ||
          (legacy && name !== "undo-" + hash([raw.link,u.msg]) + ".json")) throw bad(UNREADABLE,503);
    }
    const group = byLink.get(raw.link) ?? {
      file: { v: 1, link: raw.link, peer: raw.peer, owner: raw.owner, revision: 0, entries: [] } as Markers,
      legacy: new Map<string,Guard>(),
    };
    if (raw.peer !== group.file.peer || raw.owner !== group.file.owner) throw bad(UNREADABLE,503);
    if (legacy) group.legacy.set(name, { dir: raw.dir, undo: raw.undo });
    else group.file = raw as Markers;
    byLink.set(raw.link,group);
  }
  for (const [id,{ file: saved, legacy }] of byLink) change(t => {
    const l = t.link(id);
    for (const name of legacy.keys()) t.files.set(name,null);
    if (l?.forgotten) {
      t.files.set(undoName(id),null);
      return;
    }
    // Missing links can reappear on a second folder restore. Convert old
    // files now, even if there's no thread to reconcile on this start.
    if (legacy.size) {
      for (const entry of legacy.values()) {
        const same = saved.entries.find(g => g.undo.msg === entry.undo.msg);
        if (!same) saved.entries.push(entry);
        else if (entry.undo.applied) same.undo.applied = true;
      }
      t.files.set(undoName(id),saved);
    }
    if (!l || l.fp !== saved.peer || !hasIdentity() || myFp() !== saved.owner) return;
    if ((l.undoRevision ?? 0) < saved.revision) { l.undoRevision = saved.revision; delete l.undoIds; }
    if ((l.undoRevision ?? 0) > saved.revision) {
      saved.revision = l.undoRevision!;
      t.files.set(undoName(id),saved);
    }
    const unseen: Record<string,number> = {};
    for (const g of saved.entries) if (g.unseen) unseen[g.undo.msg] = g.undo.sent;
    if (Object.keys(unseen).length) l.unseenUndo = unseen;
    else delete l.unseenUndo;
    const queued = new Set(loadOut(id).items.map(o => o.kind === "media" ? o.target : o.msg));
    const active = new Set(jobs().filter(a => a.link === id).map(a => a.msg));
    for (const g of saved.entries) {
      const u = g.undo;
      let row = itemOf(t,l,u.msg,() => true);
      if (g.unseen && row && (row.dir !== g.dir || !row.undo)) delete l.unseenUndo![u.msg];
      if (row && row.dir !== g.dir) continue;
      if (row?.undo && (!u.applied || row.undo.applied) && !queued.has(u.msg) && !active.has(u.msg)) continue;
      row ??= addItem(t,l,{ id:u.msg, dir:g.dir, at:u.sent, kind:"text" });
      // A timestamp disagreement on the same side must never reveal content.
      if (row.undo?.applied) u.applied = true;
      redact(t,l,row,u);
      if (g.dir === "out" && !u.applied) (l.pendingUndo ??= {})[u.msg] = 0;
      else delete l.pendingUndo?.[u.msg];
    }
    if (l.unseenUndo) expireUnseen(t,l,Date.now());
  });
}

function undoOnce(id: string, msg: string, sender: string, body: any) {
  const refuse = (reason: UndoRefusal) => ({ status: "refused" as const, reason });
  if (typeof body?.operation !== "string" || !operationId.test(body.operation) || !mc.ID.test(msg)) return refuse("send-changed");
  const key = hash(["undo", sender, body.operation]), file = receiptName(id, key.slice(0, 2));
  if (!loadLinks().links.some(l => l.id === id && !l.forgotten)) return refuse("destination");
  const saved = readJson(file);
  if (saved !== undefined && (!obj(saved) || saved.v !== 1 || !obj(saved.entries))) throw bad(UNREADABLE, 503);
  const entries = saved?.entries ?? {}, prior = entries[key];
  if (prior) return prior.msg === msg ? prior.result : refuse("send-changed");
  if (body.lookup === true) return { status: "unknown" };
  if (body.lookup !== undefined && body.lookup !== false) return refuse("send-changed");
  const record = (t: Tx, result: unknown) => {
    // Redaction may already have replaced a legacy album snapshot in
    // this same bucket. Merge into that journal entry, never the old copy.
    const staged = t.files.get(file) as { entries: Record<string, unknown> } | undefined;
    t.files.set(file, { v: 1, entries: { ...(staged?.entries ?? entries), [key]: { msg, result } } });
    return result;
  };
  try {
    return change(t => {
      const l = linkFor(t, id), row = itemOf(t, l, msg, () => true), now = Date.now();
      let taking = false;
      if (!row?.undo || row.dir !== "out") {
        const reason = eligibility(l, row, now);
        if (reason || !row) return record(t, refuse(reason ?? "destination"));
        const undo: Removal = { msg, sent: row.at, issued: now, request: mc.newId(), original: undoKind(row)! };
        if (!l.undo) undo.local = undo.applied = true;
        redact(t, l, row, undo);
        if (!undo.local) {
          const queued = carryUndo(t,l,undo,false,now,true);
          (l.pendingUndo ??= {})[msg] = retryAfter(l,now);
          taking = !!queued && !queued.waiting && reachable(l);
          if (taking) t.after.unshift(() => {
            const first = firstUndos.get(id) ?? new Set<string>();
            first.add(msg);
            firstUndos.set(id,first);
          });
        }
      }
      return record(t, { status: "accepted", item: itemView(row,l,taking) });
    }, true);
  } catch (error) {
    const reason = refusalOf(error);
    if (reason !== "queue" && reason !== "storage" && reason !== "destination") throw error;
    try { return change(t => record(t, refuse(reason)), true); }
    catch (e) { if (refusalOf(e) === "storage") return refuse("storage"); throw e; }
  }
}

// ── reactions ────────────────────────────────────────────
/** Their reaction to a message in this chat, either side's: one each, the newest counts, and an empty one takes it off.
 *  One that comes late is behind by its counter and by its clock, and changes nothing; behind by its counter alone, it's
 *  from an OS brought back from a backup, and counts. A message this OS doesn't have, or one taken back, has nothing to
 *  put it on: taken and let go. */
function takeReaction(t: Tx, link: Link, m: Record<string, any>): boolean {
  const emoji = m.emoji === "" ? "" : emojiOf(m.emoji);
  if (emoji === null || typeof m.msg !== "string" || !mc.ID.test(m.msg)) return false;
  const row = itemOf(t, link, m.msg, (i) => !i.undo);
  const was = row?.react;
  if (!row || (was?.n !== undefined && m.n <= was.n && m.at <= (was.at ?? 0))) return true;
  const tell = !!emoji && row.dir === "out" && !was?.told;
  row.react = { ...(was?.mine && { mine: was.mine }), ...(emoji && { theirs: emoji }), n: m.n, at: m.at, ...((tell || was?.told) && { told: true }) };
  link.reactRevision = (link.reactRevision ?? 0) + 1;
  // said once a message, for the owner's own words only, and never which one: a notice holds nothing of a chat
  if (tell) noticeAfter(t, link, `react:${row.id}`, `${link.name} reacted to your message`);
  t.after.push(() => changed(link.id));
  return true;
}
/** The owner's reaction: put on, changed for another, or taken off (null). Nothing goes when it's that already. */
function reactTo(id: string, msg: string, input: any) {
  const emoji = input?.emoji === null ? null : emojiOf(input?.emoji);
  if (!emoji && input?.emoji !== null) throw bad("Pick one emoji.");
  return change((t) => {
    const l = activeLink(t, id);
    if (!albumActive(l)) throw sendBad(l.mismatch ? "identity" : "destination", "Check this connection first.", 409);
    if (!l.reacts) throw bad(`${l.name}'s OS can't show reactions yet.`, 409);
    const row = itemOf(t, l, msg, (i) => !i.undo);
    if (!row) throw bad("That message couldn't be found.", 404);
    if (row.out?.state === "failed") throw bad("That message wasn't delivered.", 409);
    if ((row.react?.mine ?? null) !== emoji) {
      queue(t, l, "control", { what: "react", msg, emoji: emoji ?? "" }, Date.now());
      const { mine: _, ...theirs } = row.react ?? {};
      row.react = { ...theirs, ...(emoji && { mine: emoji }) };
      l.reactRevision = (l.reactRevision ?? 0) + 1;
      t.after.push(() => changed(id));
    }
    return { item: itemView(row, l) };
  }, true);
}

function addText(t: Tx, link: Link, text: string) {
  const now = Date.now(), q = queue(t, link, "text", { text, sent: now }, now)!;
  return addItem(t, link, { id: q.id, dir: "out", at: now, kind: "text", text, out: queued(q) });
}

const messageVideo = (url: string) => {
  const video = youtubeId(url);
  return video && /^[A-Za-z0-9_-]{11}$/.test(video) ? video : null;
};
type TextReceipt = { input: string; result: { status: "accepted"; item: Omit<ItemView, "text" | "links"> }
  | { status: "refused"; reason: SendRefusal } };
const receiptPrefix = (link: string) => `sends-${link}-`;
const receiptName = (link: string, bucket: string) => `${receiptPrefix(link)}${bucket}.json`;
const hash = (value: unknown) => createHash("sha256").update(bytesOf(value)).digest("hex");
const operationId = /^[A-Za-z0-9_-]{16,64}$/;

export function sendText(id: string, input: any) {
  const text = said(input?.text, LIMITS.text, "The message", { lines: true });
  return change(t => {
    const l = activeLink(t,id);
    return { item: itemView(addText(t,l,text),l,true) };
  }, true);
}

function textReceipt(id: string, sender: string, operation: unknown, input: unknown) {
  if (typeof operation !== "string" || !operationId.test(operation)) return refused("send-changed");
  const link = loadLinks().links.find(l => l.id === id && !l.forgotten);
  if (!link) return refused("destination");
  const key = hash([sender, operation]), inputHash = hash(input ?? null);
  const file = receiptName(link.id, key.slice(0, 2));
  const saved = readJson(file);
  if (saved !== undefined && (!obj(saved) || saved.v !== 1 || !obj(saved.entries))) throw bad(UNREADABLE, 503);
  const entries: Record<string, TextReceipt> = saved?.entries ?? {};
  const prior = entries[key];
  if (!prior) return { status: "unknown" as const, file, entries, key, inputHash };
  if (!obj(prior) || typeof prior.input !== "string" || !obj(prior.result)) throw bad(UNREADABLE, 503);
  if (prior.input !== inputHash) return refused("send-changed");
  if (prior.result.status === "refused") {
    if (!isSendRefusal(prior.result.reason)) throw bad(UNREADABLE, 503);
    return prior.result;
  }
  const item = prior.result.item;
  if (prior.result.status !== "accepted" || !obj(item) || item.dir !== "out" || item.kind !== "text" ||
      !mc.ID.test(item.id) || !posInt(item.seq) || !posInt(item.at)) throw bad(UNREADABLE, 503);
  const current = itemOf(new Tx(), link, item.id, i => i.dir === "out");
  if (!current) throw bad(UNREADABLE, 503);
  if (current.undo) return { status: "accepted" as const, item: itemView(current,link) };
  const text = said(input, LIMITS.text, "The message", { lines: true });
  const links = linksIn(text).map(url => ({ url, youtube: messageVideo(url) }));
  return { status: "accepted" as const, item: { ...item, undo: undoView(current,link), text, ...(links.length && { links }) } };
}

function textResult(id: string, sender: string, operation: unknown, input: unknown) {
  const result = textReceipt(id, sender, operation, input);
  return result.status === "unknown" ? { status: "unknown" } : result;
}

function sendTextOnce(id: string, sender: string, operation: unknown, input: unknown): SendOutcome<ItemView> {
  const saved = textReceipt(id, sender, operation, input);
  if (saved.status !== "unknown") return saved;
  const { file, entries, key, inputHash } = saved;
  const record = (t: Tx, result: TextReceipt["result"]) => {
    t.files.set(file, { v: 1, entries: { ...entries, [key]: { input: inputHash, result } } });
  };
  try {
    let text: string;
    try { text = said(input, LIMITS.text, "The message", { lines: true }); }
    catch (e) {
      if (!(e instanceof ContentError)) throw e;
      throw sendBad(e.code === 413 ? "text-length" : "text-empty", e.message, e.code);
    }
    return change((t) => {
      const linked = linkFor(t, id);
      if (linked.mismatch || linked.state === "keyChanged") throw sendBad("identity", "Check their identity.", 409);
      const active = activeLink(t, id);
      if (unconfirmed.has(id)) throw sendBad("destination", "This link couldn’t be confirmed.", 409);
      const made = addText(t, active, text);
      made.operation = { key, input: inputHash };
      const { id: msg, seq, at, out } = made;
      record(t, { status: "accepted", item: { id: msg, seq, at, out, dir: "out", kind: "text" } });
      return { status: "accepted", item: itemView(made,active,true) };
    }, true);
  } catch (e) {
    const reason = refusalOf(e);
    if (!reason) throw e; // A journal may already exist. Only a receipt lookup can settle that uncertainty.
    const result = refused(reason);
    try {
      return change((t) => { record(t, result); return result; }, true);
    } catch (error) {
      if (refusalOf(error) === "storage") return refused("storage");
      throw error;
    }
  }
}

/** The ask for a key or password a locked note answers: theirs, on this link, still open. One already answered is open
 *  again when no note for it got there (its value was never kept here, so it can only be given again). */
function wantedBy(t: Tx, l: Link, msg: string): Item {
  const ask = itemOf(t, l, msg, (i) => i.dir === "in" && i.kind === "ask" && i.ask?.want === "secret");
  if (!ask?.ask) throw bad("That request couldn't be found.", 404);
  if (ask.ask.answer) {
    const notes = t.book(l.id).items.filter((i) => i.dir === "out" && i.locked?.for === msg);
    if (!notes.length || notes.some((i) => i.out?.state !== "failed")) throw bad("You've answered that one already.", 409);
  }
  return ask;
}
export function sendLocked(id: string, input: any) {
  const label = said(input?.label, LIMITS.label, "What it's for");
  const secret = exact(input?.secret, LIMITS.secret, "The value");
  const username = exact(input?.username, LIMITS.username, "The user name", { optional: true, oneLine: true });
  const note = said(input?.note, LIMITS.note, "The note", { lines: true, optional: true });
  const url = input?.url ? webLink(input.url) : "";
  if (url === null) throw bad("The address must start with https:// or http://.");
  const opens = input?.opens === undefined ? 1 : input.opens;
  if (opens !== 1 && opens !== 3) throw bad("A locked note opens once or three times.");
  const expires = (input?.expires ?? "24h") as LockedExpiry;
  if (!Object.hasOwn(LOCKED_EXPIRY, expires)) throw bad("A locked note lasts 1 hour, 24 hours or 7 days.");
  if (input?.for !== undefined && (typeof input.for !== "string" || !mc.ID.test(input.for))) throw bad("That request couldn't be found.", 404);
  return change((t) => {
    const l = activeLink(t, id), now = Date.now();
    const ask = input?.for === undefined ? null : wantedBy(t, l, input.for);
    // only to a key their OS gave in the last 8 days (a stale one waits for nothing: the value is never kept here)
    const box = l.boxes.at(-1);
    if (!box || !boxFresh(box, now) || loadOut(l.id).items.some((x) => !x.env)) throw bad(WAIT_LOCKED, 409, { waiting: true });
    // the check words first: a locked note to a person nobody checked goes only when the owner says so
    if (!l.checked && input?.anyway !== true) throw bad(`You haven't compared check words with ${l.name} yet. Compare them first, or send it anyway.`, 409, { unchecked: true });
    const expiresAt = now + LOCKED_EXPIRY[expires];
    const q = queue(t, l, "locked", { label, ...(username && { username }), secret, ...(url && { url }), ...(note && { note }), opens, expiresAt, ...(ask && { for: ask.id }) }, now, { expiresAt })!;
    if (ask) { ask.ask!.answer = { choice: SECRET_CHOICES[0], line: "", at: now }; t.after.push(() => changed(l.id)); }
    return { item: itemView(addItem(t, l, { id: q.id, dir: "out", at: now, kind: "locked", locked: { label, opens, opensLeft: opens, expiresAt, state: "sending", openedAt: [], ...(ask && { for: ask.id }) }, out: { state: "queued" } })) };
  });
}

export function sendAsk(id: string, input: any) {
  const title = said(input?.title, LIMITS.askTitle, "The question");
  const detail = said(input?.detail, LIMITS.askDetail, "The detail", { lines: true, optional: true });
  if (input?.want !== undefined && input.want !== "secret") throw bad("Ask for a key or password, or ask a question.");
  const want = input?.want === "secret" ? { want: "secret" as const } : {};
  const given = input?.want === "secret" ? [...SECRET_CHOICES] : input?.choices === undefined ? [...DEFAULT_CHOICES] : input.choices;
  if (!Array.isArray(given) || given.length < 2 || given.length > LIMITS.choices) throw bad(`Give 2 to ${LIMITS.choices} choices.`);
  const choices = given.map((c: unknown) => said(c, LIMITS.choice, "A choice"));
  if (new Set(choices).size !== choices.length) throw bad("Each choice once.");
  return change((t) => {
    const l = activeLink(t, id), now = Date.now();
    const q = queue(t, l, "ask", { title, ...(detail && { detail }), choices, ...want }, now)!;
    return { item: itemView(addItem(t, l, { id: q.id, dir: "out", at: now, kind: "ask", ask: { title, detail, choices, ...want, answer: null }, out: queued(q) })) };
  });
}

/** A message of the owner's that couldn't be delivered, sealed again and sent (same message, a fresh envelope). A locked
 *  note can't be: its value was never kept here. */
export function sendAgain(id: string, msg: string) {
  return change((t) => {
    const l = activeLink(t, id), now = Date.now();
    const it = itemOf(t, l, msg, (i) => i.dir === "out");
    if (!it?.out) throw bad("That message couldn't be found.", 404);
    if (it.out.state !== "failed") throw bad("That one isn't stuck: there's nothing to send again.", 409);
    if (it.kind === "share") throw bad("Choose the item again to share it.",409);
    if (it.kind === "locked") throw bad("A locked note can't be sent again: its value was never kept here. Send a new one.", 409);
    const fields = it.kind === "text" ? { text: it.text, sent: it.at }
      : it.kind === "ask" ? { title: it.ask!.title, ...(it.ask!.detail && { detail: it.ask!.detail }), choices: it.ask!.choices, ...(it.ask!.want && { want: it.ask!.want }) }
      : { ask: it.answer!.ask, choice: it.answer!.choice, ...(it.answer!.line && { line: it.answer!.line }) };
    it.out = queued(queue(t, l, it.kind, fields, now, { id: it.id })!);
    t.after.push(() => changed(l.id));
    return { item: itemView(it, l) };
  });
}

export function answerAsk(id: string, msg: string, input: any) {
  const line = said(input?.line, LIMITS.answerLine, "The line", { optional: true });
  return change((t) => {
    const l = activeLink(t, id), now = Date.now();
    const ask = itemOf(t, l, msg, (i) => i.dir === "in" && i.kind === "ask");
    if (!ask?.ask) throw bad("That question couldn't be found.", 404);
    if (ask.ask.answer) throw bad("You've answered that one already.", 409);
    const choice = typeof input?.choice === "string" ? input.choice : "";
    if (!ask.ask.choices.includes(choice)) throw bad("Pick one of the choices.");
    // (a secret goes in its locked note, which answers the ask itself; the only answer here is no. The line crosses and is
    //  kept as any message is, so a key in it is stopped)
    if (ask.ask.want && choice === SECRET_CHOICES[0]) throw bad("Send it in the locked note.");
    if (ask.ask.want && keyIn(line)) throw bad("That note looks like it holds a key. Send it in the locked note instead.");
    const q = queue(t, l, "answer", { ask: msg, choice, ...(line && { line }) }, now)!;
    ask.ask.answer = { choice, line, at: now };
    return { item: itemView(addItem(t, l, { id: q.id, dir: "out", at: now, kind: "answer", answer: { ask: msg, title: ask.ask.title, choice, line }, out: queued(q) })) };
  });
}

/** One open of a locked note that came in: its value, once. The last open (or its time running out) wipes it. */
function useLocked(t: Tx, id: string, msg: string, now: number, by: "open" | "vault" | "filer" = "open") {
  const l = linkFor(t, id);
  const it = itemOf(t, l, msg, (i) => i.dir === "in" && i.kind === "locked");
  if (!it?.locked) throw bad("That locked note couldn't be found.", 404);
  const locked = t.locked(l.id), note = locked.notes[msg];
  if (by !== "vault" && locked.handoff?.[msg]) throw bad("This locked note is being saved to the Vault. Try again in a moment.", 409);
  if (by !== "filer" && locked.filing?.[msg]) throw bad(BEING_FILED, 409);
  if (!note) return { gone: it.locked.state === "expired" ? "expired" : "cleared" } as const;
  if (note.expiresAt <= now) {
    delete locked.notes[msg];
    it.locked.state = "expired"; it.locked.opensLeft = 0;
    t.after.push(() => changed(l.id));
    return { gone: "expired" } as const;
  }
  const first = !it.locked.openedAt.length;
  note.opensLeft -= 1;
  if (note.opensLeft <= 0) delete locked.notes[msg];
  it.locked.opensLeft = Math.max(0, note.opensLeft);
  it.locked.state = note.opensLeft <= 0 ? "cleared" : "opened";
  it.locked.openedAt.push(now);
  if (first && l.state === "active" && t.links.settings.receipts) receipt(t, l, "opened", [msg], now);
  t.after.push(() => changed(l.id));
  return { note, label: it.locked.label, opensLeft: it.locked.opensLeft, state: it.locked.state };
}
const BEING_FILED = "This locked note is being saved to your password manager. Try again in a moment.";
const GONE = { expired: "This locked note ran out of time and was wiped.", cleared: "This locked note has been opened and cleared." };
export function openLocked(id: string, msg: string) {
  const r = change((t) => useLocked(t, id, msg, Date.now()));
  if ("gone" in r) throw bad(GONE[r.gone!], 410, { state: r.gone });
  const { note } = r;
  return { value: { label: r.label, username: note.username, secret: note.secret, url: note.url, note: note.note }, opensLeft: r.opensLeft, state: r.state };
}
/** File a locked note's value in the password manager, server-side, through the
 *  secret card's own save (server/secret-asks.ts give): the owner never has to see or copy it. It counts as one open,
 *  used only once it's saved: the note is claimed first (nothing else opens it or saves it meanwhile), and let go again
 *  when the save didn't happen. Every press for one note carries the same token, so a press after a lost answer or a
 *  stop is the same save. The rest of the note (user name, website, note) isn't secret-card material: it's handed back, since
 *  the note may be gone after this. */
export async function fileLocked(id: string, msg: string, input: any) {
  if (!config.secrets.filer) throw bad(FILE_ONLY_NO_FILER, 409);
  await settleFilings(); // (a claim a stop left behind)
  const note = change((t) => {
    const l = linkFor(t, id), it = itemOf(t, l, msg, (i) => i.dir === "in" && i.kind === "locked");
    if (!it?.locked) throw bad("That locked note couldn't be found.", 404);
    if (it.locked.filed) throw bad(`This one is saved already, as "${it.locked.filed.name}".`, 409);
    const held = t.locked(l.id);
    if (held.handoff?.[msg]) throw bad("This locked note is being saved to the Vault. Try again in a moment.", 409);
    const n = held.notes[msg];
    if (held.filing?.[msg]) throw bad(BEING_FILED, 409);
    if (!n || n.expiresAt <= Date.now()) throw bad(GONE[it.locked.state === "cleared" ? "cleared" : "expired"], 410);
    (held.filing ??= {})[msg] = { at: Date.now() };
    return { ...n };
  });
  if (CRASH_AT === "filing") process.kill(process.pid, "SIGKILL");
  filingNow.add(`${id}:${msg}`);
  try { return await fileClaimed(id, msg, note, input); } finally { filingNow.delete(`${id}:${msg}`); }
}
/** The claims this process is working on: any other was cut off by a stop. */
const filingNow = new Set<string>();
const fileToken = (id: string, msg: string) => createHash("sha256").update(`locked-note:${id}:${msg}`).digest("base64url");
const endFiling = (t: Tx, id: string, msg: string) => {
  const locked = t.locked(id);
  if (!locked.filing?.[msg]) return;
  delete locked.filing[msg];
  if (!Object.keys(locked.filing).length) delete locked.filing;
};
/** It's in the password manager: the open is used, the card says so, the claim ends (all at once). */
const filed = (id: string, msg: string, name: string) => change((t) => {
  const mine = itemOf(t, linkFor(t, id), msg, (i) => i.dir === "in" && i.kind === "locked");
  if (mine?.locked?.filed) { endFiling(t, id, msg); return mine.locked.opensLeft; }
  const u = useLocked(t, id, msg, Date.now(), "filer");
  if (mine?.locked) mine.locked.filed = { name, at: Date.now() };
  endFiling(t, id, msg);
  return "gone" in u ? 0 : u.opensLeft;
});
async function fileClaimed(id: string, msg: string, note: LockedNote, input: any) {
  let r: { say: string; name: string };
  try {
    const secrets = await import("./secret-asks.ts");
    r = await secrets.give({ token: fileToken(id, msg), name: input?.name, value: note.secret, tell: false, ...(input?.replace === true && { replace: true }) }, "locked-note");
  } catch (e) {
    // not saved, or the password manager couldn't say: the note is the owner's again, and Save again finds out which
    try { change((t) => endFiling(t, id, msg)); } catch { /* settleFilings lets it go */ }
    throw e;
  }
  if (CRASH_AT === "filed") process.kill(process.pid, "SIGKILL");
  const rest = { username: note.username, url: note.url, note: note.note };
  let opensLeft: number | null = null;
  try { opensLeft = filed(id, msg, r.name); }
  catch { /* it's saved: that's what is said, whatever became of the note meanwhile (settleFilings finishes a claim left) */ }
  return { ok: true as const, say: r.say, name: r.name, opensLeft, rest };
}
/** Claims a stop cut off: one that was saved is recorded and its open used; any other is let go. */
async function settleFilings() {
  const left: { id: string; msg: string }[] = [];
  try {
    for (const l of loadLinks().links) for (const msg of Object.keys(loadLocked(l.id).filing ?? {}))
      if (!filingNow.has(`${l.id}:${msg}`)) left.push({ id: l.id, msg });
    if (!left.length) return;
    const secrets = await import("./secret-asks.ts");
    for (const x of left) {
      if (filingNow.has(`${x.id}:${x.msg}`)) continue; // (claimed again while this waited)
      const name = secrets.savedAs(fileToken(x.id, x.msg));
      if (name === null) change((t) => endFiling(t, x.id, x.msg));
      else filed(x.id, x.msg, name);
    }
  } catch (e: any) { console.error(`[messages] a save to the password manager couldn't be settled (${e?.code ?? "error"}).`); }
}
/** Hand a locked note's value to the Vault for one of the owner's agents, server-side (counts as one open). Safe to
 *  press again: (1) the save is claimed first, recorded with the note (its value and opens stay as they are, and
 *  nothing else may open it meanwhile); (2) the value goes to the Vault; (3) the open is used and the save recorded on
 *  the card. A save the Vault refused is let go (no open used); one already done for this agent and name is just said
 *  to be done; one a stop cut off between (1) and (3) is finished by the sweep, the Vault's write being the same value
 *  again. The Vault's copy lasts: it's the agent's from then on. */
export function lockedToVault(id: string, msg: string, input: any) {
  if (!features.on("vault")) throw bad("The Vault is off on this OS.", 409);
  const profile = typeof input?.profile === "string" ? input.profile : "";
  if (!config.hermes.profiles.some((p) => p.id === profile)) throw bad("Pick one of your agents.");
  const name = typeof input?.name === "string" ? input.name.trim() : "";
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(name)) throw bad("Name it in capitals, like GITHUB_TOKEN.");
  const step = change((t) => {
    const l = linkFor(t, id), it = itemOf(t, l, msg, (i) => i.dir === "in" && i.kind === "locked");
    if (!it?.locked) throw bad("That locked note couldn't be found.", 404);
    if (it.locked.saved?.some((x) => x.profile === profile && x.name === name)) return { done: true as const, opensLeft: it.locked.opensLeft };
    const locked = t.locked(l.id), note = locked.notes[msg], pending = locked.handoff?.[msg];
    if (locked.filing?.[msg]) throw bad(BEING_FILED, 409);
    if (pending && (pending.profile !== profile || pending.name !== name)) throw bad("This note is already being saved to the Vault under another name. Try again in a moment.", 409);
    if (pending && !pending.op) throw bad("This note is already being saved to the Vault. Try again in a moment.", 409);
    if (!note || note.expiresAt <= Date.now()) throw bad("This locked note isn't there to save any more.", 410);
    // a value the agent's .env can't give back exactly (more than one line, a ${NAME} it would expand): said now, before
    // anything is claimed or an open used
    const cant = vault.cantHold(note.secret);
    if (cant) throw bad(cant);
    // (pressed again while one is on its way, or after a stop: the same save, with the same id)
    const h = (locked.handoff ??= {})[msg] = pending ?? { profile, name, at: Date.now(), op: mc.newId(16), before: vault.keyState(profile, name) };
    return { done: false as const, value: note.secret, h };
  });
  if (step.done) return { ok: true, opensLeft: step.opensLeft };
  if (CRASH_AT === "vault") process.kill(process.pid, "SIGKILL");
  return finishVault(id, msg, step.h, step.value);
}
const letGo = (id: string, msg: string) => change((t) => { const h = t.locked(id).handoff; if (h) { delete h[msg]; if (!Object.keys(h).length) delete t.locked(id).handoff; } });
/** A claimed save finished, once: written with its id unless the .env already has it (a stop came after the write),
 *  and never over that key when it changed since the save was claimed (then the save is let go, its open unused); then
 *  the open is used and the item says it's saved; then the save's mark comes out of the .env. */
function finishVault(id: string, msg: string, h: Handoff, value: string) {
  if (!h.op || !vault.hasMark(h.profile, h.op)) {
    if (!h.op || vault.keyState(h.profile, h.name) !== h.before) {
      try { letGo(id, msg); } catch { /* the sweep tries it again */ }
      throw bad(`${h.name} changed in the Vault after you pressed Save, so this wasn't saved over it. Press Save to Vault again to save it now.`, 409);
    }
    try { vault.setVar(h.profile, h.name, value, { op: h.op }); }
    catch (e: any) {
      try { letGo(id, msg); } catch { /* the sweep tries it again */ }
      throw bad(textOf(e?.message, 200) || "The Vault didn't take it.");
    }
    if (CRASH_AT === "vault-written") process.kill(process.pid, "SIGKILL");
  }
  // the Vault has it now: whatever happens next, that's said (pressing Save again would only say it's done)
  let r: { ok: true; opensLeft: number | null };
  try {
    r = change((t) => {
      const u = useLocked(t, id, msg, Date.now(), "vault");
      const it = itemOf(t, linkFor(t, id), msg, (i) => i.dir === "in" && i.kind === "locked");
      if (it?.locked) (it.locked.saved ??= []).push({ profile: h.profile, name: h.name, at: Date.now() });
      const x = t.locked(id).handoff;
      if (x) { delete x[msg]; if (!Object.keys(x).length) delete t.locked(id).handoff; }
      (t.links.vaultMarks ??= []).push({ profile: h.profile, op: h.op! });
      return { ok: true as const, opensLeft: "gone" in u ? 0 : u.opensLeft };
    });
  } catch { return { ok: true, opensLeft: null }; }
  dropMarks();
  return r;
}
/** Marks of finished saves taken out of the agents' .env files (each forgotten once it's out). */
function dropMarks() {
  for (const m of loadLinks().vaultMarks ?? []) {
    try {
      if (config.hermes.profiles.some((x) => x.id === m.profile)) vault.dropMark(m.profile, m.op);
      change((t) => { t.links.vaultMarks = (t.links.vaultMarks ?? []).filter((x) => x.op !== m.op); if (!t.links.vaultMarks.length) delete t.links.vaultMarks; });
    } catch (e: any) { console.error(`[messages] a finished save's mark couldn't be taken out of the Vault yet (${e?.code ?? "error"}).`); }
  }
}
/** Saves to the Vault a stop cut off: finished once (written already, or written now from the note, still there), or
 *  let go when it can't be (the note gone before it was written, that key changed since, the agent gone). */
function finishHandoffs() {
  if (!features.on("vault")) return 0;
  const pending: { id: string; msg: string; h: Handoff }[] = [];
  for (const l of loadLinks().links) for (const [msg, h] of Object.entries(loadLocked(l.id).handoff ?? {})) pending.push({ id: l.id, msg, h });
  let n = 0;
  for (const p of pending) {
    const value = loadLocked(p.id).notes[p.msg]?.secret;
    try {
      const known = config.hermes.profiles.some((x) => x.id === p.h.profile);
      const written = known && !!p.h.op && vault.hasMark(p.h.profile, p.h.op);
      if (!known || (!written && value === undefined)) letGo(p.id, p.msg);
      else { finishVault(p.id, p.msg, p.h, value ?? ""); n++; }
    } catch (e: any) { console.error(`[messages] a save to the Vault couldn't be finished (${e?.message ?? "error"}).`); }
  }
  dropMarks();
  return n;
}

const unreadItem = (i: Item, read: number) => !i.undo && i.dir === "in" && i.seq > read && !i.mine?.readAt;

export function markRead(id: string, input: any) {
  const upTo = Number.isSafeInteger(input?.upTo) && input.upTo > 0 ? input.upTo : 0;
  const shown: unknown = input?.ids;
  if (shown !== undefined && (!Array.isArray(shown) || shown.length > 100 ||
      !shown.every((msg) => typeof msg === "string" && mc.ID.test(msg)))) throw bad("Say which messages were read.");
  return change((t) => {
    const l = linkFor(t, id), b = t.book(l.id), now = Date.now();
    // A covered message counts as seen here, so it stops asking for attention. The person who sent it is told it was
    // read only once it has been uncovered.
    const ids: string[] = [];
    let marked = false;
    if (Array.isArray(shown)) {
      // A visible row can be read even when someone has never scrolled far enough to see older ones.
      const skipPages = new Set(b.older.filter(page => page.last <= b.read).map(page => page.n));
      for (const msg of new Set<string>(shown)) {
        const it = itemOf(t, l, msg, (i) => unreadItem(i, b.read), skipPages);
        if (!it) continue;
        it.mine = { ...it.mine, readAt: now };
        marked = true;
        if (cover(it, l)) it.quiet = b.held = true;
        else ids.push(it.id);
      }
      if (!marked) return { read: b.read };
    } else {
      // Older clients still say "through". Do not repeat a receipt already sent for an individual row.
      const to = Math.min(upTo, b.next - 1);
      if (to <= b.read) return { read: b.read };
      const inRange = (i: Item) => i.seq <= to && unreadItem(i, b.read);
      const read = (items: Item[]) => items.filter(inRange).filter((i) => !cover(i, l) || !(i.quiet = b.held = true)).map((i) => i.id);
      ids.push(...read(b.items));
      for (const o of b.older) if (o.last > b.read && o.first <= to) {
        const page = archivePage(t, l.id, o.n);
        ids.unshift(...read(page.items));
        t.files.set(olderName(l.id, o.n), page); // (written back only when one was held)
      }
      b.read = to;
    }
    const advance = (items: Item[]) => {
      for (const i of items) {
        if (i.seq <= b.read) continue;
        // (rows come in rising order; a placeholder that aged out leaves a hole, which is not something unread)
        if (unreadItem(i, b.read)) return false;
        b.read = i.seq;
      }
      return true;
    };
    if (b.older.every(o => o.last <= b.read || advance(archivePage(t, l.id, o.n).items))) advance(b.items);
    if (ids.length && l.state === "active" && t.links.settings.receipts) receipt(t, l, "read", ids, now);
    t.after.push(() => changed(l.id));
    return { read: b.read };
  });
}

/** The owner opened a link or card in a message, or pressed Watched on a video card. */
export function seen(id: string, input: any) {
  const what = input?.what === "watched" ? "watched" : input?.what === "opened" ? "opened" : null;
  if (!what || typeof input?.msg !== "string") throw bad("Say which message, and opened or watched.");
  return change((t) => {
    const l = linkFor(t, id), now = Date.now();
    const it = itemOf(t, l, input.msg, (i) => i.dir === "in" && i.kind === "text");
    if (!it?.text || it.undo) throw bad("That message couldn't be found.", 404);
    if (what === "watched" && !linksIn(it.text).some((u) => messageVideo(u))) throw bad("That message has no video in it.");
    it.mine ??= {};
    const field = what === "watched" ? "watchedAt" : "openedAt";
    if (it.mine[field]) return { item: itemView(it) };
    it.mine[field] = now;
    if (l.state === "active" && t.links.settings.receipts) receipt(t, l, what, [it.id], now);
    t.after.push(() => changed(l.id));
    return { item: itemView(it) };
  });
}

export function setSettings(input: any) {
  if ((input?.receipts === undefined && input?.coverOffensive === undefined) ||
      (input?.receipts !== undefined && typeof input.receipts !== "boolean") ||
      (input?.coverOffensive !== undefined && typeof input.coverOffensive !== "boolean"))
    throw bad("Choose which message settings to change.");
  return change((t) => {
    if (input.coverOffensive !== undefined) {
      t.links.settings.coverOffensive = input.coverOffensive;
      if (!input.coverOffensive) for (const l of t.links.links) tellShown(t, l);
      t.after.push(() => changed(null));
    }
    if (input.receipts !== undefined && t.links.settings.receipts !== input.receipts) {
      t.links.settings.receipts = input.receipts;
      for (const l of t.links.links) if (l.state === "active") queue(t, l, "control", { what: "receipts", on: input.receipts }, Date.now(), { quiet: true });
    }
    return { settings: t.links.settings };
  });
}

/** Take a person off: the link stops both ways, what waited is wiped. `forget`: their messages go too. */
export async function remove(id: string, forget: boolean) {
  linkFor(null, id);
  stopCarrier(id);
  // it stops here at once (nothing more goes or comes on it). A caller's OS then tells the host, signed, and keeps
  // telling it (the carry loop) until a signed answer says it heard; a host's caller hears on its next knock.
  const done = change((t) => {
    const x = linkFor(t, id);
    // (told with its own counter, past everything sealed before it)
    if (x.role === "caller" && live(x) && x.host) { x.tell = true; x.n += 1; x.removeN = x.n; }
    if (x.handle && live(x)) {x.pendingDecision="closed"; t.after.push(scheduleSync);}
    if (live(x)) end(t, x, "removed", Date.now());
    if (forget) {
      if (guards.size(undoName(id))) t.files.set(undoName(id), null);
      delete x.unseenUndo;
      const b = t.book(x.id);
      for(const part of [b.items,...b.older.map(o=>olderItems(x.id,o.n))]) for(const item of part) {
        if (item.album) { t.after.push(() => eraseSlots(item.album!)); continue; }
        if(!item.share?.size) continue;
        for(let n=0;n*PART<item.share.size;n++) t.files.set(mediaName(x.id,item.dir,item.id,n),null);
      }
      for (const o of b.older) t.files.set(olderName(x.id, o.n), null);
      if (b.older.length) t.files.set(indexName(x.id), null);
      t.books.delete(x.id);
      t.files.set(threadName(x.id), null);
      for (let bucket = 0; bucket < 256; bucket++) {
        const file = receiptName(x.id, bucket.toString(16).padStart(2, "0"));
        if (disk.size(file)) t.files.set(file, null);
      }
      // the link previews the owner asked for in their messages go with them
      const kept = loadPreviews();
      if (Object.values(kept).some((p) => p.link === x.id)) t.files.set(PREVIEWS, { v: 1, items: Object.fromEntries(Object.entries(kept).filter(([, p]) => p.link !== x.id)) });
      // a removal still to be told keeps the link's record, and nothing else, until it's told; a host keeps only the card
      // key and the link's id (for FORGOTTEN_KEEP), so the door can still tell that caller, signed, that the link ended
      if (x.tell || x.pendingDecision || x.role === "host") {
        x.forgotten = true; delete x.nickname; x.name = ""; x.checked = false; x.boxes = [];
        delete x.undoIds; delete x.undoRevision; delete x.pendingUndo;
        delete x.checkedAt; delete x.mismatch; delete x.refused; delete x.lastHeard;
      } else t.links.links = t.links.links.filter((y) => y.id !== x.id);
    }
    t.after.push(() => { changed(null); background("Telling the other OS about a removal", tellRemoved(id)); });
    return { ok: true };
  });
  return done;
}
const telling = new Set<string>();
const tellWait = new Map<string, { at: number; ms: number }>(); // a removal not told yet: when to try again
/** Tell the host this OS removed it, with the removal's counter. Done only when the host says, signed and bound to that
 *  very call, that the link ended (or was refused); a signed error, busy, clock or anything else is tried again (a
 *  while later, longer each time, up to RETRY_MAX_MS), however long it takes, and the record is kept meanwhile even
 *  when its owner forgot the history. A host whose last control is past the removal's counter says so: the counter
 *  moves past it and it's told again. */
async function tellRemoved(id: string) {
  const l = loadLinks().links.find((x) => x.id === id);
  if (!l?.tell || !l.host || telling.has(id) || !features.on("messages")) return;
  const wait = tellWait.get(id);
  if (wait && Date.now() < wait.at) return;
  telling.add(id);
  let done = false;
  const turn = turnNow();
  try {
    const r = await doorCall(targetOf(l), "/remove", { n: l.removeN ?? l.n }, { signal: turn.signal }).catch(() => null);
    if (!r?.signed || !stillOn(turn)) return;
    const state = r.data?.state;
    if (state === "stale" && Number.isSafeInteger(r.data?.ctl) && r.data!.ctl >= 0) {
      change((t) => { const x = t.link(id); if (x?.tell) { x.n = Math.max(x.n, r.data!.ctl) + 1; x.removeN = x.n; } });
      return;
    }
    if (state !== "ended" && state !== "refused") return;
    change((t) => {
      const x = t.link(id);
      if (!x) return;
      delete x.tell; delete x.removeN;
      if (x.forgotten) t.links.links = t.links.links.filter((y) => y.id !== id);
    });
    done = true;
  } catch (e: any) { console.error(`[messages] a removal couldn't be noted as told yet (${e?.message ?? "error"}).`); }
  finally {
    telling.delete(id);
    if (done) tellWait.delete(id);
    else {
      const ms = Math.min(RETRY_MAX_MS, (tellWait.get(id)?.ms ?? 500) * 2);
      tellWait.set(id, { at: Date.now() + ms, ms });
      setTimeout(() => background("Telling the other OS about a removal", tellRemoved(id)), ms).unref();
    }
  }
}

// ── what the screen reads ────────────────────────────────
function unreadOf(l: Link, b: Book) {
  let n = b.items.filter((i) => unreadItem(i, b.read)).length;
  for (const o of b.older) if (o.last > b.read) n += olderItems(l.id, o.n).filter((i) => unreadItem(i, b.read)).length;
  return n;
}
// Only include the category in the inbox. No attachment bytes, URLs, note bodies or project grants.
function inboxHint(item: Item): PersonView["preview"] {
  const mime = item.share?.mime;
  const media = mime === "image/gif" ? "gif" : mime?.startsWith("audio/") ? "audio"
    : mime?.startsWith("image/") ? "photo" : mime?.startsWith("video/") ? "video" : undefined;
  return { dir: item.dir, kind: item.kind, share: item.share?.kind, media };
}
function personView(l: Link, t?: Tx): PersonView {
  const b = t ? t.book(l.id) : loadBook(l.id), lastItem = b.items.at(-1);
  const last = !lastItem ? null : cover(lastItem, l) ? "Covered message" : lastItem.kind === "text" ? firstLine(lastItem.text ?? "").slice(0, 140)
    : lastItem.kind === "share" ? lastItem.share?.title??"Shared item"
    : lastItem.kind === "locked" ? `Locked note · ${lastItem.locked?.label}` : lastItem.kind === "ask" ? lastItem.ask?.title ?? "" : `Answered: ${lastItem.answer?.choice}`;
  return {
    ...(l.undo && albumActive(l) ? { undo: true } : {}),
    ...(l.undoRevision && { undoRevision: l.undoRevision }),
    ...(l.reacts && albumActive(l) ? { reacts: true } : {}),
    ...(l.reactRevision && { reactRevision: l.reactRevision }),
    ...(l.albums && albumActive(l) ? { albums: true } : {}),
    ...(l.handle ? {handle:l.handle, ...(l.state==="active" && networkView().connected ? presence.get(l.id):{})} : {}),
    ...(l.handle && live(l) && networkView().connected ? { photo: contactPhotos.get(l.id)?.photo } : {}),
    id: l.id, name: l.nickname || l.name, profileName: l.name, nickname: l.nickname, state: l.state, role: l.role, checked: l.checked, checkedAt: l.checkedAt ?? null,
    ...(lastItem && !lastItem.undo ? { preview: inboxHint(lastItem) } : {}),
    unread: unreadOf(l, b), lastAt: lastItem?.at ?? null, last, theirReceipts: l.theirReceipts,
    waiting: (t ? t.out(l.id) : loadOut(l.id)).items.filter((o) => OWNER_KINDS.has(o.kind)).length, host: l.role === "caller" ? l.host ?? null : null,
    away: awayOf(l),
    unconfirmed: live(l) ? unconfirmed.get(l.id) ?? null : null,
    mismatch: l.mismatch ? { name: l.mismatch.name, at: l.mismatch.at } : null,
  };
}
function itemView(i: Item, link?: Link, fresh = false): ItemView {
  const v: ItemView = { seq: i.seq, id: i.id, dir: i.dir, at: i.at, kind: i.kind };
  if (i.undo) return { ...v, kind: "text", text: "Message taken back", removed: true, undo: undoView(i, link, fresh) };
  if (link) v.covered = cover(i, link);
  if (link && i.dir === "out") v.undo = undoView(i, link, fresh);
  if (i.share) v.share = {...i.share};
  if (i.album) v.attachments = i.album.map(publicSlot);
  else if (i.share?.size && i.share.mime) v.attachments = [{ id: i.id, name: i.share.title, size: i.share.size, mime: i.share.mime, preview: i.share.mime.startsWith("image/") }];
  if (i.text !== undefined) { v.text = i.text; const links = linksIn(i.text); if (links.length) v.links = links.map((url) => ({ url, youtube: messageVideo(url) })); }
  if (i.locked) v.locked = { ...i.locked, openedAt: [...i.locked.openedAt] };
  if (i.ask) v.ask = { ...i.ask, choices: [...i.ask.choices] };
  if (i.answer) v.answer = { ...i.answer };
  if (i.out) v.out = { ...i.out };
  if (i.mine) v.mine = { ...i.mine };
  if (i.react?.mine || i.react?.theirs) v.reactions = { ...(i.react.mine && { mine: i.react.mine }), ...(i.react.theirs && { theirs: i.react.theirs }) };
  return v;
}
export function overview(): Overview {
  const s = loadLinks();
  return {
    me: { name: s.network?.displayName || ownerName(), fingerprint: myFp() },
    network: networkView(),
    address: config.projects.shareBaseUrl ?? null,
    settings: { ...s.settings },
    people: s.links.filter((l) => !l.forgotten).map((l) => personView(l)).sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0)),
    invites: s.invites.map((i) => ({ id: i.id, url: i.url, createdAt: i.createdAt, expiresAt: i.expiresAt, used: !!i.usedAt })),
    dropped: s.dropped ?? 0,
  };
}
export async function thread(id: string, o: { before?: number; limit?: number }): Promise<Thread> {
  const l = linkFor(null, id), b = loadBook(l.id), limit = Math.min(200, Math.max(1, o.limit || 50));
  const before = o.before && o.before > 0 ? o.before : Infinity;
  let pool = b.items.filter((i) => i.seq < before);
  for (const old of [...b.older].reverse()) {
    if (pool.length > limit) break;
    if (old.first >= before) continue;
    pool = [...olderItems(l.id, old.n).filter((i) => i.seq < before), ...pool];
  }
  const page = pool.slice(-limit);
  const firstSeq = b.older[0]?.first ?? b.items[0]?.seq ?? 0;
  // link cards: only the previews the owner asked for (Show preview). Opening a thread fetches nothing, so nobody outside
  // learns when it was opened.
  let kept: Record<string, KeptPreview> = {};
  try { kept = loadPreviews(); } catch { /* (a previews file that can't be read shows no cards; the messages still show) */ }
  const previews: Record<string, unknown> = {};
  for (const url of page.flatMap((i) => (i.text && !cover(i, l) ? linksIn(i.text) : []))) if (Object.hasOwn(kept, url)) previews[url] = kept[url].preview;
  return { person: personView(l), ...(l.undoIds && { undoIds: [...l.undoIds] }), items: page.map(i => itemView(i, l)), more: !!page.length && page[0].seq > firstSeq, read: b.read, previews, gaps: [...(b.gaps ?? [])], keys: { filer: !!config.secrets.filer } };
}

// ── link previews, only when asked ──────────────────────
type KeptPreview = { preview: Record<string, unknown>; link: string; at: number };
const PREVIEWS_MAX = 200;
function loadPreviews(): Record<string, KeptPreview> {
  const v = readJson(PREVIEWS);
  return obj(v) && obj(v.items) ? (v.items as Record<string, KeptPreview>) : {};
}
/** Show preview: a link's card, fetched now because the owner asked (behind the link preview fence: never this OS's own
 *  network), for an address that's in that message. Kept in Messages' own folder only (with its picture, small, inside
 *  it), never in the OS's shared preview database or picture folder, and gone with the person when they're forgotten. */
export async function previewLink(id: string, msg: string, input: any, turn = turnNow()) {
  const l = linkFor(null, id), url = typeof input?.url === "string" ? input.url : "";
  const it = change((t) => itemOf(t, l, msg, (i) => i.kind === "text"));
  if (!it?.text || it.undo) throw bad("That message couldn't be found.", 404);
  if (!url || !linksIn(it.text).includes(url)) throw bad("That address isn't in that message.");
  const unfurl = await import("./unfurl.ts");
  const preview: Record<string, unknown> = unfurl.previewsOff
    ? { url, kind: "web", site: "", title: url, description: "", author: null, image: null, durationSec: null, views: null, published: null, score: null, comments: null, fetchedAt: new Date().toISOString(), error: "Link previews are off on this OS." }
    : await unfurl.fetchPreview(url, { image: unfurl.imageData });
  if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
  change((t) => {
    if (!t.link(l.id) || t.link(l.id)?.forgotten) throw bad("That person was forgotten meanwhile, so nothing was kept.", 409);
    if (!itemOf(t, l, msg, i => !i.undo && !!i.text && linksIn(i.text).includes(url))) throw bad("That message was taken back, so nothing was kept.", 409);
    const items: Record<string, KeptPreview> = { ...loadPreviews(), [url]: { preview, link: l.id, at: Date.now() } };
    const keep = Object.entries(items).sort((a, b) => b[1].at - a[1].at).slice(0, PREVIEWS_MAX);
    t.files.set(PREVIEWS, { v: 1, items: Object.fromEntries(keep) });
  });
  return { preview };
}

// ── the routes ───────────────────────────────────────────
type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = { on: (method: string, pattern: string, h: Handler) => void; json: (res: ServerResponse, code: number, body: unknown) => void; body: (req: IncomingMessage, max?: number) => Promise<any> };

export function register({ on, json, body }: Kit, isOwner: (req: IncomingMessage) => boolean) {
  // the owner's alone: a request carrying an Authorization header (an agent key, a project key, a link key) is refused by
  // its presence, with the owner's cookie or without; a family, viewer or caller sign-in never gets here either
  // each request belongs to the time it came in: switched off (and on again) while its body is still on its way, or
  // while it waits on anything, it changes nothing (turnNow, stillOn)
  const turns = new WeakMap<IncomingMessage, Turn>();
  const turnOf = (req: IncomingMessage) => turns.get(req) ?? turnNow();
  const mine = (h: Handler): Handler => async (req, res, u, p) => {
    turns.set(req, turnNow());
    if (req.headers.authorization !== undefined) return json(res, 403, NO_AGENTS);
    if (!isOwner(req)) return json(res, 403, { error: "Only the owner's own sign-in opens Messages." });
    res.setHeader("referrer-policy", "no-referrer");
    return h(req, res, u, p);
  };
  // a locked note's secret is carried to and from the owner's browser only over https or on this machine itself: over a
  // plain http address on the home network the opened value would cross it readable (server/secure-page.ts)
  const overHttps = (h: Handler): Handler => async (req, res, u, p) =>
    protectedConnection(req) ? h(req, res, u, p) : json(res, 403, { error: NEEDS_HTTPS });
  const input = (req: IncomingMessage, max = 32_000) => body(req, max).then((v: unknown) => {
    if (!stillOn(turnOf(req))) throw bad(SWITCHED_OFF, 409);
    return v;
  }, (e: unknown) => {
    if (e instanceof SyntaxError) throw bad("Send valid details.");
    if (e instanceof Error && e.message === "body too large") throw bad("That's too much to send at once.", 413);
    throw e;
  });
  const B = "/os/api/messages";

  for (const route of actions) {
    const handler:Handler = async (req,res,u,params)=>{
      const data = route.method==="GET" || route.method==="DELETE" ? undefined : await input(req,route.max);
      // a read whose screen has gone needs no answer; anything that changes something runs to its end
      const gone = new AbortController();
      if (route.method === "GET") res.once("close", () => { if (!res.writableFinished) gone.abort(); });
      const result = await route.run(params.map(decodeURIComponent),data,u,turnOf(req), `owner:${personOf(req)?.name ?? "owner"}`, route.method === "GET" ? gone.signal : undefined);
      if (!stillOn(turnOf(req))) throw bad(SWITCHED_OFF,409);
      return json(res,200,result);
    };
    on(route.method,B+route.path,mine(route.https?overHttps(handler):handler));
  }

  // Timer gates run synchronously at startup and on every feature change. Only read
  // the stored profile inside syncNetwork, where a failed recovery stays in Messages.
  every("messages-relay", "Messages: private delivery", forTest("BWOS_MESSAGES_POLL_MS") || 3000, syncNetwork, {
    first: 500,
    on: () => features.on("messages") && !!process.env.BWOS_MESSAGES_RELAY,
    what: "Exchanges sealed messages with your contacts.",
  });
  every("messages-carry", "Messages: carrying to linked OSes", 10_000, carry, { first: 0, on: () => features.on("messages"), what: "Keeps one held request open to each OS this one linked to through its invite, and sends what's waiting; tells an open screen when a linked OS stops answering." });
  every("messages-sweep", "Messages: locked notes and keys", 60_000, sweep, { first: 0, what: "Wipes locked notes whose time ran out (switched off too), and makes a new box key every 7 days." });
  features.onChange(() => { if (!features.on("messages")) { stopAll(); online.setMailbox(undefined); } });
}

// A directory link uses the same pinned signing key, check words, outbox, encrypted messages,
// receipts, storage and owner access rules as a direct link. Only the transport is different.
type Profile = Omit<Network, "connected" | "photos" | "appLinks">;
const offline: Profile = { handle: "", mode: "local", presence: false, lastSeen: false };
const profile = (): Profile => loadLinks().network ?? offline;
/** Has the owner said yes to App Links with this mailbox? A yes given for another one doesn't count here. */
const saidYes = () => !!loadLinks().siteYes && loadLinks().siteYes === online.mailboxName();
const answering = () => Date.now() - onlineAt < 45000;
/** Tells server/online.ts where the owner stands: App Links comes and goes with it. */
const tellOnline = () => online.setMailbox(!features.on("messages") ? undefined : !["private", "public"].includes(profile().mode) ? null : { name: online.mailboxName(), yes: saidYes(), answering });
const USERNAME = /^[a-z][a-z0-9_]{2,23}$/;
const relayOrigin = () => {
  const address = process.env.BWOS_MESSAGES_RELAY;
  if (!address) throw bad("The relay isn’t set up for this OS. You can still use local Messages.", 503);
  const url = URL.parse(address);
  if (
    !url ||
    url.origin !== address ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
  )
    throw bad("Check the Messages service address on this OS.", 503);
  return url.origin;
};
let onlineAt = 0,
  pulseAt = 0,
  networkRevision = 0,
  configuring = false,
  needsCode = false; // the line is invite only and turned the last save away: every screen asks for the code
const presence = new Map<string, { online?: boolean; lastSeen?: number }>();
const contactPhotos = new Map<string, { tag: string; photo: string }>();
const linksView = (): Network["appLinks"] => { const at = online.bringsLinks(); return at ? { for: at, said: profile().mode !== "local" && saidYes() } : undefined; };
const networkView = (): Network => ({ ...profile(), blocks: 1,
  ...(profile().safety && { coverOffensive: !!loadLinks().settings.coverOffensive, abuseContact: contactAddress(profile().abuseContact) || undefined }),
  ...(loadLinks().erase && { deletePending: true as const }),
  ...(needsCode && { needsCode: true as const }),
  ...(linksView() && { appLinks: linksView() }),
  editable: true, photos: true, connected: profile().mode !== "local" && answering() });
const networkBusy = "Messages can’t reach the relay. Try again in a moment.";
const networkOnly = "Choose Private or Public in Messages to use the relay.";
async function relay(op: "profile" | "search" | "connect" | "sync" | "wait" | "report" | "block" | "erase" | "codes", data: unknown, turn: Turn, cancel?: AbortSignal) {
  if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
  const path = "/v1/" + op,
    body = bytesOf(data),
    sign = identity().sign,
    at = Date.now(),
    nonce = mc.newId();
  const sig = mc.signDoor(sign, { method: "POST", path, link: sign.pub, at, nonce, body });
  const address = relayOrigin();
  const signals = [turn.signal, AbortSignal.timeout(op === "wait" ? 30_000 : 12000)];
  if (cancel) signals.push(cancel);
  try {
    const r = await fetch(address + path, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any(signals),
      headers: {
        "content-type": "application/json",
        "x-sign": sign.pub,
        "x-signature": sig,
        "x-nonce": nonce,
        "x-at": String(at),
      },
      body,
    });
    if (!r.ok) {
      await r.body?.cancel();
      if (r.status === 422 && op === "profile") throw bad("Choose a different name or username without offensive words.");
      if (r.status === 409 && op === "profile") throw bad("That username is taken. Choose another.", 409);
      // a line that's invite only (server/message-joining.ts): `joinCode` has the screen ask for one (a phone gets only the
      // words, and reads `needsCode` after them)
      if (op === "profile" && (r.status === 428 || r.status === 410)) needsCode = true;
      if (r.status === 428 && op === "profile") throw bad("This line is invite only. Enter the join code you were given.", 409, { joinCode: true });
      if (r.status === 410 && op === "profile") throw bad("That join code doesn’t work. It may be used already or too old. Ask for a new one.", 409, { joinCode: true });
      if (r.status === 404 && op === "codes") throw bad("That code was used or cancelled already.", 409);
      if (r.status === 429) throw bad(op === "codes" ? "Cancel a code that’s still open, or wait a minute, and try again." : "There’s a lot waiting. Try again in a minute.", 429);
      if (r.status === 404 || r.status === 403) throw bad("This account isn’t available right now.", 409);
      throw bad(networkBusy, 503);
    }
    // Upload-only sync never consumes or acknowledges mail. The relay has
    // no send-only endpoint, so stop reading its redundant response here.
    if (op === "sync" && cancel) { await r.body?.cancel(); return {}; }
    const result = plainJson(await readCapped(r, op === "wait" ? 64 : ANSWER_MAX));
    if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
    if (!result) throw bad(networkBusy, 503);
    return result;
  } catch (e) {
    if (e instanceof ContentError) throw e;
    throw bad(networkBusy, 503);
  }
}
/** What the line says about itself and this member, in every answer to a save or a sync. */
const lineSays = (r: any): Pick<Profile, "safety" | "abuseContact" | "lineHost"> => ({
  safety: r.safety === 1 ? 1 : undefined, abuseContact: (r.safety === 1 && contactAddress(r.abuseContact)) || undefined, lineHost: r.host === 1 ? true : undefined,
});
/** The line's join codes, for its host: what's open and used, a new one (`make`: who it's for), one taken back (`cancel`). */
async function joinCodes(ask: { make?: string; cancel?: string }, turn: Turn): Promise<{ codes: JoinCode[]; code?: string; ref?: string }> {
  requireOnline();
  if (!profile().lineHost) throw bad("Only the person who runs this line can let people in.", 403);
  const r = await relay("codes", ask, turn), when = (n: unknown) => (Number.isSafeInteger(n) ? Number(n) : 0);
  if (!Array.isArray(r.codes)) throw bad(networkBusy, 503);
  return {
    codes: r.codes.slice(0, 200).map((c: any) => ({ ref: String(c?.ref ?? ""), who: textOf(c?.who, 60) ?? "", made: when(c?.made), used: c?.used ? when(c.used) : null, expires: when(c?.expires) })),
    ...(typeof r.code === "string" && { code: r.code.slice(0, 40), ref: String(r.ref ?? "") }),
  };
}
export async function configureNetwork(input: any, turn = turnNow()) {
  requireAccountReady();
  if (configuring || safetyBusy) throw bad("Wait for the last change to finish.", 409);
  const { mode, presence: show, lastSeen } = input ?? {};
  if (!["local", "public", "private"].includes(mode) || typeof show !== "boolean" || typeof lastSeen !== "boolean")
    throw bad("Choose who can find you.");
  const old = profile(),
    handle =
      mode === "local"
        ? old.handle
        : String(input?.handle ?? "")
            .trim()
            .toLowerCase()
            .replace(/^@/, "");
  if (mode !== "local" && !USERNAME.test(handle))
    throw bad("Start with a letter and use 3 to 24 letters, numbers or underscores.");
  if (mode !== "local" && old.handle && handle !== old.handle && input.previousHandle !== old.handle)
    throw bad("Your username has changed. Reopen settings and try again.", 409);
  const displayName = input.displayName === undefined ? old.displayName : said(input.displayName, LIMITS.name, "Display name");
  const offlineSearch = mode === "public" && (input.offlineSearch ?? old.offlineSearch) === true;
  configuring = true;
  stopFileSync();
  networkRevision++;
  stopRelayWake();
  try {
    let photo = old.photo;
    if (input.photo === null) photo = undefined;
    else if (input.photo !== undefined && input.photo !== old.photo) {
      const { thumbnail } = await import("./message-photo.ts");
      photo = mc.profilePhoto(await thumbnail(input.photo));
      if (!photo) throw bad("Choose a small square photo and try again.");
    }
    const next: Profile = { handle, displayName, offlineSearch, mode, presence: show, lastSeen, ...(photo && { photo }) };
    Object.assign(next, old.safety && { safety: 1, abuseContact: old.abuseContact }, old.lineHost && { lineHost: true });
    if (handle && (mode !== "local" || old.mode !== "local" || old.hidePending)) {
      try {
        rotate(Date.now());
        const r = await relay("profile", { ...next, previousHandle: old.handle, photo: mode === "local" ? null : photo ?? null, card: myCard(displayName || ownerName()), box: myBox(),
          ...(typeof input.joinCode === "string" && input.joinCode.trim() && { join: input.joinCode.trim().slice(0, 100) }) }, turn);
        if (offlineSearch && !r.editable) throw bad("Update the Messages relay to stay visible offline.", 409);
        if ((photo || old.photo) && !r.photos) throw bad("This relay needs an update for profile pictures.", 409);
        if (r.handle !== handle) throw bad(networkBusy, 503);
        Object.assign(next, lineSays(r));
      } catch (e) {
        // Stop messaging locally even if the relay cannot yet remove the listing.
        if (mode !== "local") throw e;
        next.hidePending = true;
      }
    }
    if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
    change((t) => {
      if (!old.handle && next.handle) t.links.settings.coverOffensive ??= true;
      t.links.network = next;
      // The yes to App Links is the owner's only from a screen that said it comes too, and only for the mailbox it said
      // (`appLinks` in the save: what linksView gave it). Local takes it back.
      if (mode === "local") delete t.links.siteYes;
      else if (typeof input.appLinks === "string" && input.appLinks === online.bringsLinks()) t.links.siteYes = input.appLinks;
    });
    needsCode = false;
    onlineAt = mode === "local" ? 0 : Date.now();
    pulseAt = 0;
    presence.clear(); contactPhotos.clear();
    tellOnline();
    changed(null);
    return networkView();
  } finally {
    configuring = false;
    scheduleSync();
  }
}
function requireOnline() {
  if (profile().mode === "local" || configuring) throw sendBad("destination", networkOnly, 409);
}
async function searchNetwork(input: any) {
  requireOnline();
  const query = String(input?.query ?? "")
    .trim()
    .toLowerCase()
    .replace(/^@/, "");
  if (query.length < 2 || query.length > 60 || !/[\p{L}\p{N}]/u.test(query)) return { people: [] };
  const rev = networkRevision;
  const r = await relay("search", { query }, turnNow());
  if (rev !== networkRevision || !Array.isArray(r.people)) throw bad("Search again.", 409);
  return {
    people: r.people
      .slice(0, 20)
      .flatMap((p: any) =>
        typeof p?.handle === "string" &&
        USERNAME.test(p.handle) &&
        typeof p.identity === "string" &&
        /^[\w-]{43}$/.test(p.identity) &&
        !isBlocked(p.identity) && textOf(p.name, LIMITS.name)
          ? [{ handle: p.handle, name: textOf(p.name, LIMITS.name), identity: p.identity, contactId: loadLinks().links.find(l => l.handle && live(l) && l.sign === p.identity)?.id, photo: mc.profilePhoto(p.photo) }]
          : [],
      ),
  };
}
async function connectNetwork(input: any) {
  requireOnline();
  const { handle, identity: peer } = input ?? {};
  if (
    typeof handle !== "string" ||
    !USERNAME.test(handle) ||
    typeof peer !== "string" ||
    !/^[\w-]{43}$/.test(peer) ||
    isBlocked(peer) || peer === identity().sign.pub
  )
    throw bad("Choose a person in search.");
  const rev = networkRevision;
  const { id } = await relay("connect", { handle, identity: peer }, turnNow());
  if (rev !== networkRevision || typeof id !== "string" || !mc.ID.test(id)) throw bad("Check your connection requests.", 409);
  // Persist the selected key before trusting any answer about this request.
  change((t) => {
    const was = t.link(id);
    if (was && (!was.handle || was.sign !== peer)) throw bad("This person’s identity changed.", 409);
    if (!was)
      t.links.links.push({
        id,
        role: "caller",
        state: "waiting",
        handle,
        sign: peer,
        fp: mc.fp(peer),
        name: "@" + handle,
        checked: false,
        boxes: [],
        createdAt: Date.now(),
        n: 0,
        cursor: 0,
        theirReceipts: false,
      });
  });
  changed(id);
  scheduleSync();
  return { id };
}
let ack: number[] = [];
let syncing = false,
  scheduled: ReturnType<typeof setTimeout> | undefined,
  again = false;
function scheduleSync() {
  if (!features.on("messages") || profile().mode === "local" || configuring) return;
  if (syncing) {
    again = true;
    return;
  }
  if (scheduled) return;
  scheduled = setTimeout(() => {
    scheduled = undefined;
    void syncNetwork().catch(() => {});
  }, 100);
  scheduled.unref();
}
// A wake is only a reason to run the ordinary sync. The existing timer still runs when the relay
// is older, a proxy drops the wait, or the relay has no room to hold another request.
let relayWait: AbortController | undefined;
let wakeAfter = 0, wakeRetryAt = 0;
function stopRelayWake() {
  relayWait?.abort();
  relayWait = undefined;
  wakeAfter = wakeRetryAt = 0;
}
function armRelayWake() {
  if (relayWait || performance.now() < wakeRetryAt) return;
  const wait = relayWait = new AbortController();
  const turn = turnNow(), started = performance.now();
  const paused = () => {
    // Back off when a relay or reverse proxy can't hold this request. Leave polling on its old cadence.
    wakeRetryAt = performance.now() + 60_000 + Math.random() * 15_000;
  };
  void relay("wait", { after: wakeAfter }, turn, wait.signal).then(result => {
    if (relayWait !== wait || !stillOn(turn)) return;
    relayWait = undefined;
    if (result.wake === true) scheduleSync();
    else if (result.wake === false && performance.now() - started >= 20_000) armRelayWake();
    else paused();
  }).catch(() => {
    if (relayWait !== wait) return;
    relayWait = undefined;
    paused();
  });
}
function relayContact(t: Tx, row: any, now: number) {
  const card = cardOf(row?.card),
    box = card && mc.boxKeyOf(row.box, card.sign);
  if (
    !card ||
    !box ||
    box.createdAt > now + SKEW ||
    typeof row.id !== "string" ||
    !mc.ID.test(row.id) ||
    typeof row.handle !== "string" ||
    !USERNAME.test(row.handle) ||
    isBlocked(card.sign) || card.sign === identity().sign.pub
  )
    return;
  let l = t.link(row.id);
  if (!l) {
    // A directory response cannot initiate a conversation as the local owner, nor accept on their behalf.
    if (
      row.state !== "asked" ||
      row.role !== "host" ||
      profile().mode !== "public" ||
      t.links.links.filter((x) => x.state === "asked").length >= 25
    )
      return;
    l = {
      id: row.id,
      role: "host",
      state: "asked",
      handle: row.handle,
      name: card.name,
      sign: card.sign,
      fp: mc.fp(card.sign),
      boxes: [box],
      checked: false,
      n: 0,
      cursor: 0,
      theirReceipts: false,
      createdAt: now,
    };
    t.links.links.push(l);
    noticeAfter(t, l, "request", card.name + " wants to connect");
    t.after.push(() => changed(row.id));
  }
  if (!live(l) || !l.handle || l.sign !== card.sign || l.role !== row.role) return;
  if (l.handle !== row.handle) {
    l.handle = row.handle;
    t.after.push(() => changed(row.id));
  }
  if (row.photo !== undefined) {
    const photo = mc.profilePhoto(row.photo);
    t.after.push(() => {
      if (photo && typeof row.photoTag === "string" && mc.ID.test(row.photoTag)) contactPhotos.set(row.id, { tag: row.photoTag, photo });
      else contactPhotos.delete(row.id);
      changed(row.id);
    });
  }
  const newest = l.boxes.at(-1);
  if (!newest || (box.id !== newest.id && box.createdAt > newest.createdAt)) {
    l.boxes = [...l.boxes, box].slice(-3);
    sealWaiting(t, l, now);
  }
  if (l.name !== card.name) {
    l.name = card.name;
    t.after.push(() => changed(row.id));
  }
  if (l.state === "waiting" && row.state === "active") {
    l.state = "active";
    l.acceptedAt = now;
    queue(t, l, "control", { what: "receipts", on: t.links.settings.receipts }, now, { quiet: true });
    t.after.push(() => changed(row.id));
  }
  if (l.state === "active" && row.state === "active") {
    if ((!l.advertised || !l.advertisedUndo || !l.advertisedReacts) && queue(t, l, "control", { what: "receipts", on: t.links.settings.receipts }, now, { quiet: true }))
      l.advertised = true;
    const activity = {
      ...(typeof row.online === "boolean" ? { online: row.online } : {}),
      ...(posInt(row.lastSeen) && row.lastSeen <= now + SKEW ? { lastSeen: row.lastSeen } : {}),
    };
    if (JSON.stringify(presence.get(l.id)) !== JSON.stringify(activity))
      t.after.push(() => {
        presence.set(row.id, activity);
        changed(row.id);
      });
  }
}
async function syncNetwork() {
  if (!configuring) tellOnline(); // (at start too: the first look at the stored profile is here)
  if (features.on("messages") && loadLinks().erase) return void await finishErase(turnNow());
  if (!features.on("messages") || configuring || syncing) return;
  // A lost reply cannot leave a block only on one side. One retry per ordinary poll,
  // never to a replacement mailbox. A direct-only block can join a later enrollment.
  if (profile().safety && !safetyBusy && Date.now() >= nextBlock) {
    const peer = loadLinks().blocked?.find(p => p.pending !== undefined && (!p.pending || p.pending === relayOrigin()));
    if (peer) {
      nextBlock = Date.now() + 6000;
      safetyBusy = true;
      void sendBlock(peer, true, turnNow()).catch(() => {}).finally(() => { safetyBusy = false; });
    }
  }
  if (profile().mode === "local") return;
  syncing = true;
  again = false;
  const rev = networkRevision,
    turn = turnNow(),
    now = Date.now();
  try {
    const links = loadLinks().links.filter((l) => l.handle);
    const decisions = links
      .filter((l) => l.pendingDecision)
      .slice(0, 200)
      .map((l) => ({ id: l.id, state: l.pendingDecision }));
    const send: mc.Envelope[] = [];
    let left = 950000;
    for (const l of links)
      if (l.state === "active") {
        for (const o of loadOut(l.id).items) {
          if (!o.env || o.bytes > left || send.length >= 100) break;
          handed(l.id, o.target ?? o.msg);
          send.push(o.env);
          left -= o.bytes;
        }
      }
    const net = profile();
    const result = await relay(
      "sync",
      { decisions, send, ack, box: myBox(), wake: true,
        photoTags: Object.fromEntries([...contactPhotos].map(([id, info]) => [id, info.tag])), active: (net.presence || net.lastSeen) && pulseAt > now - 30000 },
      turn,
    );
    if (rev !== networkRevision || !stillOn(turn)) return;
    const { links: rows, sent: accepted, mail, closed } = result;
    if (!Array.isArray(rows) || !Array.isArray(accepted) || !Array.isArray(mail) || !Array.isArray(closed))
      throw bad(networkBusy, 503);
    const done = new Set(send.filter((e) => accepted.includes(e.id)).map((e) => e.id));
    const windows = new Map<string, { env: mc.Envelope; seq: number }[]>();
    const nextAck: number[] = [];
    let blocked = false;
    change((t) => {
      const net = t.links.network, says = lineSays(result);
      if (net && (Object.keys(says) as (keyof typeof says)[]).some((k) => net[k] !== says[k])) {
        Object.assign(net, says);
        t.after.push(() => changed(null));
      }
      for (const d of decisions) {
        const l = t.link(d.id);
        if (l && l.pendingDecision === d.state) delete l.pendingDecision;
      }
      for (const row of rows.slice(0, 100)) relayContact(t, row, Date.now());
      for (const l of t.links.links) {
        if (!l.handle || !live(l)) continue;
        if (closed.includes(l.id)) {
          end(t, l, "ended", Date.now());
          continue;
        }
        if (l.state !== "active" || !send.some(e => e.link === l.id)) continue;
        const out = t.out(l.id);
        // A relay that declined the first handoff (for example a full
        // mailbox) is waiting too. Only an accepted id leaves the queue.
        settledUndo(t,l,out.items.filter(o => o.urgent && send.some(e => e.id === o.msg)));
        if (!done.size) continue;
        for (const o of out.items) if (done.has(o.msg)) sent(t, l, o.msg, o.kind, true, Date.now());
        out.items = out.items.filter((o) => !done.has(o.msg));
        out.bytes = out.items.reduce((n, o) => n + o.bytes, 0);
        if (out.items[0]?.env) again = true;
      }
      const incoming = new Map<string, mc.Envelope[]>();
      let room = QUOTA - reservedUse();
      for (const row of mail.slice(0, 100)) {
        if (!posInt(row?.seq)) continue;
        const env = mc.envelopeOf(row.env),
          l = env && t.link(env.link);
        if (env?.id.startsWith("album1_")) {
          if (l?.handle && l.state === "active" && !l.forgotten) {
            const group = windows.get(l.id) ?? [];
            group.push({ env, seq: row.seq }); windows.set(l.id, group);
          } else nextAck.push(row.seq);
          continue;
        }
        if (env && l?.handle && l.state === "active") {
          // No hourly allowance here: the relay hands every contact's mail
          // through this one page, so mail left on it for one busy link would
          // hide everyone else's (and could reorder that link's own). What a
          // link may plant is bounded where it lands (quota, the mailbox's own
          // cap, the unseen take-back cap).
          const size = envBytes(env);
          if (room < size) { blocked = true; break; }
          room -= size;
          const batch = incoming.get(l.id) ?? [];
          batch.push(env);
          incoming.set(l.id, batch);
        }
        nextAck.push(row.seq);
      }
      for (const [id, envs] of incoming) receiveAll(t, t.link(id)!, envs, Date.now());
    });
    // File-only acks ride the next ordinary poll or wake. Texts still get
    // their prompt follow-up. A failed write leaves that mail on the relay.
    if (nextAck.length) again = true;
    ack = nextAck;
    for (const [id, batch] of windows) {
      const before = ack.length;
      try {
        if (!linkFor(null, id).albums) ack.push(...batch.map(row => row.seq));
        else receiveWindow(id, batch.map(row => row.env), i => ack.push(batch[i].seq));
      } catch { /* An identity warning or a local failure waits for a poll. */ }
      if (ack.length - before < batch.length) blocked = true;
    }
    scheduleFileSync();
    if (!networkView().connected) changed(null);
    onlineAt = Date.now();
    if (!blocked && result.wake === true && loadLinks().links.some(l => l.handle && l.state === "active")) {
      // The next envelope after a full page can wake us. If quota stopped the page, only polling retries it.
      wakeAfter = mail.slice(0, 100).reduce((last, row) => posInt(row?.seq) ? Math.max(last, row.seq) : last, 0);
      armRelayWake();
    } else stopRelayWake();
  } catch (e) {
    if (onlineAt && !networkView().connected) {
      onlineAt = 0;
      for (const l of loadLinks().links) if (l.handle) firstUndos.delete(l.id);
      presence.clear(); contactPhotos.clear();
      changed(null);
    }
    throw e;
  } finally {
    syncing = false;
    if (again) scheduleSync();
  }
}
function pulse() {
  if (profile().mode !== "local") {
    pulseAt = Date.now();
    scheduleSync();
  }
  return { ok: true };
}

// One dispatch table for the owner's signed-in browser and the owner's paired app.
// The app can only name these actions. There is no general OS request proxy.
type Action = {
  method: string;
  path: string;
  https?: boolean;
  max?: number;
  run: (params: string[], body: any, u: URL, turn: Turn, sender: string, signal?: AbortSignal) => unknown;
};
const P = "/people/:id";
const num = (u: URL, name: string) => {
  const v = u.searchParams.get(name);
  return v && /^\d{1,15}$/.test(v) ? Number(v) : undefined;
};
// Private to the owner's OS. Never put nicknames in cards, invitations or relay payloads.
function setNickname(id: string, input: any) {
  const nickname = textOf(input?.nickname, LIMITS.name, { empty: true });
  if (nickname === null) throw bad("Use up to 60 characters for a nickname.");
  return change(t => {
    const l = linkFor(t, id);
    if (l.state !== "active") throw bad("Choose a connected person.", 409);
    if (nickname) l.nickname = nickname;
    else delete l.nickname;
    t.after.push(() => changed(id));
    return { ok: true };
  });
}
function cover(i: Item, link: Link, words = loadLinks().settings.coverOffensive, me = profile()): ItemView["covered"] {
  if (i.dir !== "in" || i.undo || i.shown) return;
  if (link.coverPictures && (i.share?.mime?.startsWith("image/") || i.album?.some(a => a.mime.startsWith("image/")))) return "picture";
  // (with the account deleted, the chats that stay keep their covers)
  if ((me.safety || !me.handle) && words && i.kind === "text" && i.text && offensive(i.text)) return "words";
}
/** The messages here that were seen covered and aren't covered any more: now the person who sent them is told they were read. */
function tellShown(t: Tx, l: Link) {
  const b = t.book(l.id);
  if (!b.held) return;
  const told: string[] = [];
  let still = false;
  const look = (items: Item[]) => {
    for (const i of items) {
      if (!i.quiet) continue;
      if (cover(i, l, t.links.settings.coverOffensive)) { still = true; continue; }
      delete i.quiet;
      told.push(i.id);
    }
  };
  for (const o of b.older) {
    let page: { items: Item[] };
    try { page = archivePage(t, l.id, o.n); } catch { still = true; continue; } // a file that can't be read now is looked at next time
    look(page.items);
    t.files.set(olderName(l.id, o.n), page);
  }
  look(b.items);
  if (!still) delete b.held;
  if (told.length && l.state === "active" && t.links.settings.receipts) receipt(t, l, "read", told, Date.now());
}
function uncover(id: string, msg: string) {
  return change(t => {
    const l = linkFor(t, id);
    const item = itemOf(t, l, msg, i => i.dir === "in" && !i.undo);
    if (!item) throw bad("Choose a message you received.");
    const kind = cover(item, l);
    if (kind === "picture") {
      for (const x of t.links.links) if (x.sign === l.sign) x.coverPictures = false;
    } else if (kind === "words") item.shown = true;
    // (trusting a person's pictures shows all of them, under every link to that person)
    for (const x of t.links.links) if (x === l || (kind === "picture" && x.sign === l.sign)) tellShown(t, x);
    t.after.push(() => changed(id));
    return { item: itemView(item, l) };
  });
}

let accountGeneration = 0, safetyBusy = false, erasing = false;
function requireAccountReady(generation = accountGeneration) {
  if (generation !== accountGeneration || loadLinks().erase) throw bad("Wait until your Messages account has been deleted.", 409);
}
const isBlocked = (key: string) => loadLinks().blocked?.some(p => p.identity === key);
function subject(id?: string, input?: any): BlockedPerson {
  if (id) {
    const l = linkFor(null, id);
    return { identity: l.sign, handle: l.handle, name: l.name, at: Date.now() };
  }
  const key = input?.identity, name = textOf(input?.name, LIMITS.name);
  if (typeof key !== "string" || Buffer.from(key, "base64url").length !== 32 ||
      Buffer.from(key, "base64url").toString("base64url") !== key || key === identity().sign.pub ||
      typeof input.handle !== "string" || !USERNAME.test(input.handle) || !name) throw bad("Choose a person in search.");
  return { identity: key, name, handle: input.handle, at: Date.now() };
}
function stopLink(t: Tx, l: Link) {
  delete l.pendingDecision;
  if (!live(l)) return;
  if (l.role === "caller" && l.host) {
    l.tell = true;
    l.removeN = ++l.n;
    t.after.push(() => background("Ending a connection", tellRemoved(l.id)));
  }
  end(t, l, "removed", Date.now());
  t.after.push(() => presence.delete(l.id));
}
function safetyReady(mailbox: boolean) {
  requireAccountReady();
  if (configuring || safetyBusy) throw bad("Wait for the last change to finish.", 409);
  if (mailbox && (!profile().safety || !profile().handle)) throw bad("Update the Messages mailbox first.", 409);
}
let nextBlock = 0;
async function sendBlock(peer: BlockedPerson, on: boolean, turn: Turn) {
  const answer = await relay("block", { identity: peer.identity, on }, turn);
  if (answer.ok !== true || !stillOn(turn)) throw bad(networkBusy, 503);
  change(t => {
    const entry = t.links.blocked?.find(p => p.identity === peer.identity);
    if (entry) delete entry.pending;
    if (!on) t.links.blocked = t.links.blocked?.filter(p => p.identity !== peer.identity);
  });
}
async function setBlock(peer: BlockedPerson, on: boolean, turn: Turn) {
  safetyReady(!!peer.handle);
  safetyBusy = true;
  try {
    const online = profile().handle && profile().safety;
    if (on) {
      const pending = online ? relayOrigin() : "";
      networkRevision++;
      change(t => {
        t.links.blocked = [{ ...peer, pending }, ...(t.links.blocked ?? []).filter(p => p.identity !== peer.identity)];
        for (const l of t.links.links) if (l.sign === peer.identity) stopLink(t, l);
      });
      changed(null);
    }
    if (online) {
      try { await sendBlock(peer, on, turn); }
      catch (e) {
        if (!on) throw e;
        if (peer.handle) throw bad("Blocked on this OS. The mailbox hasn’t confirmed yet. Your OS will try again.", 503);
      }
    } else if (!on) change(t => { t.links.blocked = t.links.blocked?.filter(p => p.identity !== peer.identity); });
    if (!on) { networkRevision++; changed(null); }
    return { ok: true };
  } finally { safetyBusy = false; }
}
async function reportPerson(id: string | undefined, input: any, turn: Turn) {
  safetyReady(true);
  const peer = subject(id, input);
  const { reason, note = "", messages = [], block } = input ?? {};
  if (!reasons.includes(reason) || typeof block !== "boolean") throw bad("Choose a reason and whether to block them.");
  if (typeof note !== "string" || note.length > 1000) throw bad("Use up to 1,000 characters for your note.");
  if (!Array.isArray(messages) || messages.length > 10 || (!id && messages.length) || new Set(messages).size !== messages.length)
    throw bad("Choose up to ten different texts from this person.");
  const t = new Tx();
  const selected = messages.map(msg => {
    const item = id && typeof msg === "string" && mc.ID.test(msg) &&
      itemOf(t, linkFor(t, id), msg, i => i.dir === "in" && i.kind === "text" && !i.undo);
    if (!item || !item.text) throw bad("Only text messages from this person can be included.");
    return { at: item.at, text: item.text.slice(0, 2000).toWellFormed() };
  });
  if (block) await setBlock(peer, true, turn);
  const r = await relay("report", { identity: peer.identity, reason, note, messages: selected }, turn).catch(e => {
    if (block) throw bad("They’re blocked. We couldn’t confirm your report. Try again later.", 503);
    throw e;
  });
  if (typeof r.ref !== "string" || !/^[\w-]{1,32}$/.test(r.ref)) throw bad(networkBusy, 503);
  return { ok: true, ref: r.ref };
}
async function finishErase(turn: Turn) {
  const pending = loadLinks().erase;
  if (!pending || erasing) return false;
  erasing = true;
  try {
    if (relayOrigin() !== pending.origin) return false;
    const result = await relay("erase", { confirm: pending.handle }, turn);
    if (result.deleted !== true || !stillOn(turn)) return false;
    change(t => { delete t.links.erase; });
    changed(null);
    return true;
  } catch { return false; } finally { erasing = false; }
}
async function deleteAccount(input: any, turn: Turn) {
  safetyReady(true);
  const handle = profile().handle;
  if (input?.confirm !== handle) throw bad("Type your current username to delete your Messages account.");
  const origin = relayOrigin();
  // Journal the stop and retry together before the first network wait. Ignore any old sync already in flight.
  change(t => {
    t.links.erase = { handle, origin };
    t.links.invites = [];
    for (const l of t.links.links) stopLink(t, l);
    delete t.links.network;
    delete t.links.siteYes;
    delete t.links.blocked;
  }); // (what was covered in the chats that stay is still covered: the setting stays with them)
  accountGeneration++;
  networkRevision++;
  stopRelayWake(); stopFileSync();
  presence.clear(); contactPhotos.clear(); uploads.clear();
  onlineAt = pulseAt = wakeAfter = 0;
  ack = [];
  tellOnline();
  changed(null);
  return await finishErase(turn) ? { deleted: true } : { deletePending: true };
}

const actions: Action[] = [
  { method: "POST", path: P + "/block", run: ([id], _, _u, t) => setBlock(subject(id), true, t) },
  { method: "GET", path: "/network/blocked", run: () => ({ people: (loadLinks().blocked ?? []).map(({ identity, name, handle, at }) => ({ identity, name, handle, at })) }) },
  { method: "POST", path: "/network/block", run: (_, v, _u, t) => setBlock(subject(undefined, v), true, t) },
  { method: "POST", path: "/network/unblock", run: (_, v, _u, t) => {
    const peer = loadLinks().blocked?.find(p => p.identity === v?.identity);
    if (!peer) throw bad("Choose someone from Blocked People.");
    return setBlock(peer, false, t);
  } },
  { method: "POST", path: P + "/report", run: ([id], v, _u, t) => reportPerson(id, v, t) },
  { method: "POST", path: "/network/report", run: (_, v, _u, t) => reportPerson(undefined, v, t) },
  { method: "POST", path: P + "/items/:msg/uncover", run: ([id, msg]) => uncover(id, msg) },
  { method: "POST", path: "/network/delete", run: (_, v, _u, t) => deleteAccount(v, t) },
  { method: "POST", path: P + "/items/:msg/undo", run: ([id, msg], v, _u, _t, sender) => undoOnce(id, msg, sender, v) },
  { method: "PUT", path: P + "/items/:msg/reaction", run: ([id, msg], v) => reactTo(id, msg, v) },
  { method: "POST", path: P + "/album", max: 100000, run: ([id], v, _u, turn, sender, signal) => albumAction(id, sender, v, turn, signal) },
  { method: "GET", path: P + "/items/:msg/album", run: ([id, msg], _, u, _t, _s, signal) => albumRead(id, msg, u, signal) },
  { method: "PUT", path: P + "/nickname", run: ([id], v) => setNickname(id, v) },
  { method: "GET", path: "", run: () => overview() },
  { method: "PUT", path: "/settings", run: (_, v) => setSettings(v) },
  { method: "PUT", path: "/network", run: (_, v, _u, t) => configureNetwork(v, t) },
  { method: "GET", path: "/network/codes", run: (_, _v, _u, t) => joinCodes({}, t) },
  { method: "POST", path: "/network/codes", run: (_, v, _u, t) => joinCodes({ make: textOf(v?.who, 60) ?? "" }, t) },
  { method: "DELETE", path: "/network/codes/:id", run: ([id], _v, _u, t) => joinCodes({ cancel: id }, t) },
  { method: "POST", path: "/search", run: (_, v) => searchNetwork(v) },
  { method: "POST", path: "/pulse", run: () => pulse() },
  { method: "POST", path: "/connect", run: (_, v) => connectNetwork(v) },
  { method: "POST", path: "/invites", run: (_, v, _u, t) => makeInvite(v, t) },
  { method: "DELETE", path: "/invites/:id", run: ([id]) => cancelInvite(id) },
  { method: "POST", path: "/join", run: (_, v, _u, t) => joinInvite(v, t) },
  { method: "GET", path: P, run: ([id], _, u) => thread(id, { before: num(u, "before"), limit: num(u, "limit") }) },
  { method: "DELETE", path: P, run: ([id], _, u) => remove(id, u.searchParams.get("forget") === "1") },
  { method: "POST", path: P + "/key-changed", run: ([id], v) => keyChanged(id, v) },
  { method: "POST", path: P + "/accept", run: ([id]) => decide(id, true) },
  { method: "POST", path: P + "/refuse", run: ([id]) => decide(id, false) },
  { method: "GET", path: P + "/check", run: ([id]) => checkWords(id) },
  { method: "POST", path: P + "/check", run: ([id], v) => confirmWords(id, v) },
  { method: "POST", path: P + "/read", run: ([id], v) => markRead(id, v) },
  { method: "POST", path: P + "/text", max: 64000, run: ([id], v) => sendText(id, v) },
  { method: "POST", path: P + "/text-once", max: 64000, run: ([id], v, _u, _t, sender) => sendTextOnce(id, sender, v?.operation, v?.text) },
  { method: "POST", path: P + "/text-result", max: 64000, run: ([id], v, _u, _t, sender) => textResult(id, sender, v?.operation, v?.text) },
  { method: "POST", path: P + "/locked", https: true, run: ([id], v) => sendLocked(id, v) },
  { method: "POST", path: P + "/ask", run: ([id], v) => sendAsk(id, v) },
  { method: "POST", path: P + "/items/:msg/again", run: ([id, msg]) => sendAgain(id, msg) },
  { method: "POST", path: P + "/items/:msg/preview", run: ([id, msg], v, _u, t) => previewLink(id, msg, v, t) },
  { method: "POST", path: P + "/seen", run: ([id], v) => seen(id, v) },
  { method: "POST", path: P + "/locked/:msg/open", https: true, run: ([id, msg]) => openLocked(id, msg) },
  { method: "POST", path: P + "/locked/:msg/vault", https: true, run: ([id, msg], v) => lockedToVault(id, msg, v) },
  { method: "POST", path: P + "/locked/:msg/file", https: true, run: ([id, msg], v) => fileLocked(id, msg, v) },
  { method: "POST", path: P + "/asks/:msg/answer", run: ([id, msg], v) => answerAsk(id, msg, v) },
  { method: "GET", path: "/choices", run: async () => (await import("./message-choices.ts")).choices() },
  { method: "POST", path: P + "/share", run: ([id], v, _u, t) => shareChoice(id, v, t) },
  { method: "POST", path: P + "/upload", max: 160000, run: ([id], v) => {
    try { return uploadPart(id, v); }
    catch (e) {
      const reason = refusalOf(e);
      if (v?.sendResult === true && reason) return refused(reason);
      throw e;
    }
  } },
  { method: "GET", path: P + "/items/:msg/media", run: ([id, msg], _, u) => mediaPart(id, msg, num(u, "offset") ?? 0) },
  { method: "POST", path: P + "/items/:msg/project", run: ([id, msg], v, _u, t) => projectDecision(id, msg, v, t) },
];
// A phone app from before covering draws every word and picture it is given, so a covered message reaches it as this line.
const coveredLine = (row: ItemView): ItemView => !row.covered ? row
  : { seq: row.seq, id: row.id, dir: row.dir, at: row.at, kind: "text", text: "Covered message. Open it on your OS.", ...(row.mine && { mine: row.mine }) };
function withoutCovered(value: any) {
  if (Array.isArray(value?.items)) return { ...value, items: value.items.map(coveredLine) };
  if (value?.item) return { ...value, item: coveredLine(value.item) };
  return value;
}
export async function phoneMessages(p: { path: string; method: string; body?: unknown }, signal: AbortSignal, device: string, covers = false) {
  const turn = turnNow();
  if (
    !stillOn(turn) ||
    signal.aborted ||
    typeof p.path !== "string" ||
    p.path.length > 512 ||
    !/^([/a-zA-Z0-9_-]*)(\?[a-zA-Z0-9=&_-]*)?$/.test(p.path)
  )
    throw bad("Open Messages again.", 403);
  const u = new URL("https://app.invalid/messages" + p.path),
    path = u.pathname.slice("/messages".length);
  for (const route of actions) {
    if (route.method !== p.method) continue;
    const m = new RegExp("^" + route.path.replace(/:(id|msg)/g, "([a-zA-Z0-9_-]+)") + "$").exec(path);
    if (!m) continue;
    if (bytesOf(p.body ?? {}).length > (route.max ?? 32000)) throw bad("That's too much to send at once.", 413);
    const got = await route.run(m.slice(1), p.body, u, turn, `phone:${device}`, signal), value = covers ? got : withoutCovered(got);
    if (!stillOn(turn) || signal.aborted) throw bad(SWITCHED_OFF, 409);
    if (route.path === P && route.method === "GET") return { value: phonePage(value as Thread) };
    return { value };
  }
  throw bad("That action isn't available in Messages.", 404);
}

// Only the display fields cross the owner API. A connection code lives on the receiving OS until
// Collaborate, Decline or Revoke. It travels inside the signed, sealed message and never in a URL.
type Grant = { project: string; keyId: string };
const MEDIA_MAX = ALBUM_BYTES,
  PART = 32000,
  CHUNK = 3 * PART;
const mediaType = (v: unknown): v is string =>
  typeof v === "string" &&
  /^(audio\/(mpeg|mp4|ogg|wav|aac|flac|webm|x-m4a|x-wav)|video\/(mp4|webm|quicktime)|image\/(jpeg|png|webp|gif|heic))$/.test(v);
const mediaName = (link: string, dir: "in" | "out", msg: string, part: number) =>
  "media-" +
  createHash("sha256")
    .update(JSON.stringify([link, dir, msg, part]))
    .digest("hex") +
  ".json";
function validShare(s: any): MessageShare | null {
  if (!obj(s)) return null;
  const title = textOf(s.title, 180),
    detail = textOf(s.detail, 1000, { empty: true }),
    note = textOf(s.note ?? "", LIMITS.note, { lines: true, empty: true });
  if (!title || detail === null || note === null) return null;
  const card = { title, detail, ...(note ? { note } : {}) };
  if (s.kind === "project") {
    const u = typeof s.origin === "string" && URL.parse(s.origin);
    if (!u || u.protocol !== "https:" || u.origin !== s.origin || !["viewer", "collaborator"].includes(s.role)) return null;
    return { ...card, kind: "project", role: s.role, origin: u.origin, state: "offered" };
  }
  if (s.kind === "file" || s.kind === "song") {
    if (!mediaType(s.mime) || !posInt(s.size) || s.size > MEDIA_MAX) return null;
    return { ...card, kind: s.kind, mime: s.mime, size: s.size };
  }
  if (!["skin", "addon", "plugin"].includes(s.kind)) return null;
  const url = s.url && webLink(s.url);
  if (s.url && (!url || !url.startsWith("https://"))) return null;
  if (url) {
    const parsed = URL.parse(url);
    if (
      !parsed ||
      parsed.username ||
      parsed.password ||
      isLocalHostname(parsed.hostname) ||
      (isIP(parsed.hostname.replace(/^\[|\]$/g, "")) && blockedPublicIp(parsed.hostname.replace(/^\[|\]$/g, ""))) ||
      (s.kind === "plugin" && /[?#@]/.test(url))
    )
      return null;
  }
  return { ...card, kind: s.kind, ...(url ? { url } : {}) };
}
function takeShare(t: Tx, l: Link, m: Record<string, any>, now: number): boolean {
  const share = validShare(m.share);
  if (!share || (share.kind === "project" && (typeof m.code !== "string" || !m.code || m.code.length > 4000))) return false;
  if (share.size) {
    // Each piece arrived first and was authenticated separately. Never show an incomplete attachment.
    for (let n = 0; n * PART < share.size; n++) {
      const key = mediaName(l.id, "in", m.id, n);
      const part = t.files.get(key) ?? readJson(key);
      if (typeof part !== "string" || Buffer.byteLength(part, "base64") !== Math.min(PART, share.size - n * PART)) return false;
    }
  }
  addItem(t, l, { dir: "in", kind: "share", id: m.id, at: share.kind === "file" && posInt(m.sent) && m.sent >= now - MAX_AGE && m.sent <= m.at ? m.sent : m.at, share, ...(share.kind === "project" ? { code: m.code } : {}) });
  noticeAfter(t, l, m.id, share.kind === "project" ? l.name + " invited you to a project" : l.name + " shared something");
  return true;
}
function takePart(t: Tx, l: Link, m: Record<string, any>) {
  if (
    typeof m.msg !== "string" ||
    !mc.ID.test(m.msg) ||
    !Number.isInteger(m.part) ||
    m.part < 0 ||
    m.part >= Math.ceil(MEDIA_MAX / PART) ||
    typeof m.data !== "string" ||
    !m.data ||
    m.data.length > Math.ceil(PART / 3) * 4
  )
    return false;
  const bytes = Buffer.from(m.data, "base64");
  if (bytes.length > PART || bytes.toString("base64") !== m.data) return false;
  const key = mediaName(l.id, "in", m.msg, m.part);
  if (itemOf(t, l, m.msg, i => !!i.undo)) return true;
  const old = t.files.get(key) ?? readJson(key);
  if (old !== undefined) return old === m.data;
  t.files.set(key, m.data);
  return true;
}
// A project may be busy during a decline. Retain the specific grant until revocation succeeds.
async function retryRevocation() {
  try {
    const pending = loadLinks().revoking?.slice(0, 20);
    if (!pending?.length) return;
    const c = await import("./message-choices.ts");
    for (const grant of pending) {
      try {
        c.revokeProject(grant);
      } catch (e) {
        if (!(e instanceof ContentError && e.code === 404)) continue;
      }
      change((t) => {
        t.links.revoking = t.links.revoking?.filter((g) => g.keyId !== grant.keyId);
      });
    }
  } catch {
    /* The next sweep retries from the durable list. */
  }
}
function takeDecision(t: Tx, l: Link, m: Record<string, any>) {
  if (typeof m.msg !== "string" || !mc.ID.test(m.msg) || !["joined", "declined", "revoked"].includes(m.state)) return false;
  const it = itemOf(t, l, m.msg, (i) => i.kind === "share" && i.dir === (m.state === "revoked" ? "in" : "out"));
  if (it?.share?.kind !== "project") return false;
  if (it.share.state === "offered" || m.state === "revoked") {
    it.share.state = m.state;
    delete it.code;
    if (m.state === "declined" && it.grant) {
      (t.links.revoking ??= []).push(it.grant);
      t.after.push(() => {
        void retryRevocation();
      });
    }
    t.after.push(() => changed(l.id));
  }
  return true;
}
type PreparedShare = { share: MessageShare; code?: string; grant?: Grant; bytes?: Buffer };
function enqueueShare(id: string, prepared: PreparedShare, note: string) {
  const { share, code, grant, bytes } = prepared;
  if (note) share.note = note;
  if (!validShare(share)) throw bad("Choose another item to share.");
  if (bytes && (bytes.length !== share.size || reservedUse() + bytes.length * 4 > QUOTA))
    throw sendBad("storage", "There isn’t enough room in Messages.", 413);
  return change((t) => {
    const l = activeLink(t, id),
      now = Date.now(),
      msg = mc.newId();
    if (l.handle) requireOnline();
    if (bytes)
      for (let part = 0; part * PART < bytes.length; part++) {
        const data = bytes.subarray(part * PART, (part + 1) * PART).toString("base64");
        queue(t, l, "media", { msg, part, data }, now);
        t.files.set(mediaName(id, "out", msg, part), data);
      }
    const q = queue(t, l, "share", { share, ...(share.kind === "file" && { sent: now }), ...(code ? { code } : {}) }, now, { id: msg })!;
    if (code && q.waiting) throw bad("Wait for their OS to reconnect before sharing a project.", 409);
    addItem(t, l, { id: msg, dir: "out", at: now, kind: "share", share, grant, out: queued(q) });
    return { id: msg };
  });
}
function shareNote(v: any) {
  return said(v?.note, LIMITS.note, "The note", { lines: true, optional: true });
}
async function shareChoice(id: string, v: any, turn: Turn) {
  const l = linkFor(null, id),
    note = shareNote(v);
  if (l.state !== "active") throw bad("Wait until this person accepts your request.", 409);
  if (l.handle) requireOnline();
  const provider = await import("./message-choices.ts");
  if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
  const prepared = await provider.prepareChoice(v, l.handle ? "@" + l.handle : l.name);
  try {
    if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
    return enqueueShare(id, prepared, note);
  } catch (e) {
    if (prepared.grant) provider.revokeProject(prepared.grant);
    throw e;
  }
}
const projectBusy = new Set<string>();
async function projectDecision(id: string, msg: string, v: any, turn: Turn) {
  const action = v?.action;
  if (!["join", "decline", "revoke"].includes(action) || projectBusy.has(msg))
    throw bad("Check the invitation and try again.", 409);
  const forOwner = action === "revoke";
  const find = (t: Tx) => {
    const l = linkFor(t, id);
    const it = itemOf(t, l, msg, (i) => i.dir === (forOwner ? "out" : "in") && i.share?.kind === "project");
    if (!it?.share || (!forOwner && (l.state !== "active" || it.share.state !== "offered" || !it.code)))
      throw bad("This invitation is no longer available.", 409);
    return { it, l };
  };
  projectBusy.add(msg);
  try {
    const provider = await import("./message-choices.ts");
    if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
    const { it, l } = find(new Tx());
    if (l.handle && !forOwner) requireOnline();
    let connection: string | undefined;
    if (forOwner) {
      if (!it.grant) throw bad("Manage this access from Projects.", 409);
      if (it.share?.state !== "revoked") provider.revokeProject(it.grant);
    } else if (action === "join") {
      connection = await provider.joinProject(it.code!, it.share!, () => {
        if (!stillOn(turn)) return false;
        try {
          const cur = find(new Tx());
          return cur.it.code === it.code && (!cur.l.handle || profile().mode !== "local");
        } catch {
          return false;
        }
      });
    }
    return change((t) => {
      const { it: current, l: who } = find(t);
      const state = forOwner ? "revoked" : action === "join" ? "joined" : "declined";
      current.share!.state = state;
      if (connection) current.share!.connection = connection;
      delete current.code;
      if (who.state === "active") queue(t, who, "project", { msg, state }, Date.now(), { quiet: true });
      t.after.push(() => changed(id));
      return { ok: true, connection };
    });
  } finally {
    projectBusy.delete(msg);
  }
}
type Upload = {
  id: string;
  name: string;
  mime: string;
  size: number;
  at: number;
  offset: number;
  parts: Buffer[];
  note: string;
};
const uploads = new Map<string, Upload>();
function uploadPart(id: string, v: any) {
  const l = linkFor(null, id);
  if (l.state !== "active") throw sendBad("destination", "Wait until this person accepts your request.", 409);
  if (l.handle) requireOnline();
  if (v?.sendResult === true && l.mismatch) throw sendBad("identity", "Check their identity.", 409);
  for (const [key, u] of uploads) if (Date.now() - u.at > 600000) uploads.delete(key);
  if (typeof v?.data !== "string" || v.data.length > 128000 || !Number.isSafeInteger(v.offset))
    throw sendBad("file-type", "Choose a smaller file.", 400);
  const part = Buffer.from(v.data, "base64");
  if (!part.length || part.toString("base64") !== v.data) throw sendBad("file-read", "That file couldn’t be read.", 400);
  const upload = v.upload ?? mc.newId();
  let u = uploads.get(upload);
  if (!u) {
    const choose = "Choose a picture, song or video up to 24 MB.";
    if (v.upload || v.offset !== 0) throw sendBad("upload-interrupted", choose, 400);
    if (uploads.size >= 3) throw sendBad("upload-busy", choose, 400);
    if (!posInt(v.size) || v.size > MEDIA_MAX || !mediaType(v.mime)) throw sendBad("file-type", choose, 400);
    let name: string;
    try { name = said(v.name, 180, "The file name"); }
    catch (error) {
      if (!(error instanceof ContentError)) throw error;
      throw sendBad("file-name", error.message, error.code);
    }
    u = {
      id,
      name,
      mime: v.mime,
      size: v.size,
      at: Date.now(),
      offset: 0,
      parts: [],
      note: shareNote(v),
    };
  }
  if (
    u.id !== id ||
    v.offset !== u.offset ||
    u.offset + part.length > u.size ||
    (part.length < CHUNK && u.offset + part.length !== u.size)
  )
    throw sendBad("upload-interrupted", "That upload was interrupted. Choose the file again.", 409);
  u.parts.push(part);
  u.offset += part.length;
  if (u.offset < u.size) {
    uploads.set(upload, u);
    return { upload, offset: u.offset };
  }
  uploads.delete(upload);
  const { name, mime, size } = u;
  return {
    upload,
    offset: size,
    ...enqueueShare(
      id,
      { bytes: Buffer.concat(u.parts), share: { kind: "file", title: name, detail: "", size, mime } },
      u.note,
    ),
  };
}
function mediaPart(id: string, msg: string, offset: number) {
  const t = new Tx(),
    l = linkFor(t, id),
    it = itemOf(t, l, msg, (i) => i.kind === "share");
  if (it?.album) return readSlot(l, it, it.album[0].id, offset, CHUNK, false);
  const size = it?.share?.size;
  if (!it || !size || offset >= size || offset % CHUNK) throw bad("That file couldn’t be found.", 404);
  const parts: Buffer[] = [];
  for (let i = offset; i < Math.min(size, offset + CHUNK); i += PART) {
    const data = readJson(mediaName(id, it.dir, msg, i / PART));
    if (typeof data !== "string") throw bad("That file is incomplete.", 409);
    parts.push(Buffer.from(data, "base64"));
  }
  const bytes = Buffer.concat(parts);
  return { offset: offset + bytes.length, data: bytes.toString("base64"), size, mime: it.share!.mime };
}

// Messages owns these file IDs. They are never general upload references. An immutable
// blob is promoted by the journal linking it into a row and removing the staging job.
type Slot = Attachment & { local: string; sha: string; offset: number; done: boolean };
type Album = {
  stage: "upload" | "send" | "receive"; link: string; fp: string; msg: string;
  note: string; at: number; touched: number; files: Slot[]; owner: string; input: string;
  cursor: number; windowStart?: number;
};
const ALBUMS = "albums.json";
const albumLife = forTest("BWOS_ALBUM_LIFE") || DAY;
const slotId = () => "a41b10b5" + randomBytes(12).toString("hex");
const publicSlot = ({ id, name, size, mime, preview }: Slot): Attachment => ({ id, name, size, mime, preview });
function jobs(): Album[] {
  const list = readJson(ALBUMS);
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw bad(UNREADABLE, 503);
  return list;
}
const albumActive = (l: Link) => l.state === "active" && !l.mismatch && !l.forgotten && !unconfirmed.has(l.id)
  && (!l.handle || (profile().mode !== "local" && !configuring));
function albumLink(id: string, fp?: string) {
  const l = linkFor(null, id);
  if (!features.on("messages") || !albumActive(l) || (fp && fp !== l.fp))
    throw sendBad(l.mismatch ? "identity" : "destination", "Check this connection first.", 409);
  return l;
}
const total = (a: Album) => a.files.reduce((n, f) => n + f.size, 0);
const reserve = (list: Album[]) => list.reduce((n, a) => a.stage === "send" ? n :
  n + 131072 + a.files.reduce((sum, f) => sum + f.size - f.offset + THUMB_BYTES, 0), 0);
function reservedUse() { return disk.used() + guards.used() + reserve(jobs()); }
function space(list: Album[]) {
  const need = reserve(list);
  const { bavail, bsize } = statfsSync(DIR, { bigint: true });
  if (disk.used() + guards.used() + need > QUOTA || BigInt(need + 16 * MiB) > (BigInt(forTest("BWOS_ALBUM_FREE") || 0) || bavail * bsize))
    throw sendBad("storage", "There isn’t enough room in Messages.", 507);
}
function admit(list: Album[], a: Album) {
  // Two busy senders still need room to receive from one another. An upload
  // keeps its outbound slot when the journal promotes it to a delivery.
  const direction = list.filter(j => (j.stage === "receive") === (a.stage === "receive"));
  if (direction.length >= 4 || direction.filter(j => j.link === a.link).length >= 2)
    throw sendBad("upload-busy", "Finish another upload first.", 409);
  list.push(a);
  space(list);
}
function eraseSlots(files: Slot[]) {
  for (const f of files) { disk.remove(blob(f.local)); disk.remove(thumb(f.local)); }
}
function releaseAlbums(t: Tx, list: Album[], removed: Album[], why: string) {
  if (!removed.length) return;
  t.files.set(ALBUMS, list.filter(j => !removed.includes(j)));
  for (const a of removed) {
    if (a.stage !== "send") t.after.push(() => eraseSlots(a.files));
    else {
      const l = t.link(a.link);
      const row = l && !l.forgotten && itemOf(t, l, a.msg, i => i.dir === "out");
      if (row && row.out?.state === "queued") row.out = { ...row.out, state: "failed", why };
      t.after.push(() => changed(a.link));
    }
  }
}
function sweepAlbums(now: number) {
  const list = jobs();
  const expired = list.filter(a => a.stage === "send" ? now - a.at > MAX_AGE : now - a.touched > albumLife);
  const remaining = list.filter(a => !expired.includes(a));
  const missing = remaining.filter(a => a.stage === "send" && a.files.some(f => disk.size(blob(f.local)) !== f.size));
  if (!expired.length && !missing.length) return;
  change(t => {
    releaseAlbums(t, list, expired, "Couldn't be delivered. Their OS was away too long.");
    releaseAlbums(t, remaining, missing, "One of the files is missing. Choose the files again and try sending them.");
  });
}

// Only once after recovery. Check every thread file on disk, including
// detached older pages. If any reference is uncertain, remove nothing.
let checkedOrphans = false;
function sweepOrphans() {
  const names = disk.names();
  const candidates = new Set(names.filter(n => /^(blob|thumb)-a41b10b5[0-9a-f]{24}$/.test(n)));
  if (!candidates.size) return;
  const keep = (files: Slot[]) => {
    for (const f of files) {
      if (!/^a41b10b5[0-9a-f]{24}$/.test(f.local)) throw bad(UNREADABLE, 503);
      candidates.delete(blob(f.local));
      candidates.delete(thumb(f.local));
    }
  };
  for (const a of jobs()) keep(a.files);
  for (const name of names) {
    if (!name.startsWith("thread-") || name.endsWith(".index.json")) continue;
    const page = readJson(name);
    if (!obj(page) || page.v !== 1 || !Array.isArray(page.items)) return;
    for (const row of page.items) if (row.album !== undefined) keep(row.album);
    if (page.older) for (const pageRef of page.older)
      if (!disk.size(olderName(name.slice(7, -5), pageRef.n))) return;
  }
  for (const name of candidates) disk.remove(name);
}
// Keep in step with the phone. Preserve caption lines, but normalize pasted spaces.
function albumNote(value: unknown) {
  return textOf(typeof value === "string" ? value.replace(/[^\S\r\n\t]/g, " ") : value,
    LIMITS.note, { lines: true, empty: true });
}
function checkedFiles(input: unknown): Slot[] {
  if (!Array.isArray(input) || !input.length || input.length > 5) throw sendBad("album-limit", "Choose one to five files.", 413);
  let sum = 0;
  return input.map(f => {
    if (!obj(f) || !posInt(f.size) || !mediaType(f.mime)) throw sendBad("file-type", "Check the file.", 400);
    if ((sum += f.size) > ALBUM_BYTES) throw sendBad("album-limit", "Choose smaller files.", 413);
    const name = textOf(f.name, 180);
    if (!name) throw sendBad("file-name", "Check the file name.", 400);
    return { name, mime: f.mime, size: f.size, id: mc.newId(), preview: false, local: slotId(), offset: 0, done: false, sha: "" };
  });
}
function albumShare(files: Slot[], note: string): MessageShare {
  const first = files[0];
  return { kind: "file", title: first.name, mime: first.mime, size: first.size,
    detail: files.length > 1 ? files.length + " files" : "", ...(note && { note }) };
}
function uploadStep(owner: string, transfer: string, action: "chunk" | "offset" | "finish", seq?: number, bytes?: Buffer, link?: string) {
  const list = jobs();
  const a = list.find(j => j.stage === "upload" && j.owner === owner && (!link || j.link === link)
    && j.files.some(f => f.local === transfer));
  if (!a || Date.now() - a.touched > albumLife) throw sendBad("upload-interrupted", "Start the upload again.", 404);
  if (!albumLink(a.link, a.fp).albums) throw sendBad("single-only", "Send one file at a time.", 409);
  const f = a.files.find(f => f.local === transfer)!;
  const next = Math.ceil(f.offset / SLOT_BYTES);
  if (action === "offset" || (action === "finish" && f.done)) return { next, done: f.done };
  space(list);
  if (action === "chunk") {
    if (f.done || !Number.isSafeInteger(seq) || seq! < 0 || (seq !== next && seq !== next - 1) ||
        !bytes || !bytes.length || bytes.length !== Math.min(SLOT_BYTES, f.size - seq! * SLOT_BYTES))
      throw sendBad("upload-interrupted", "Resume the upload.", 409);
    appendPart(disk, f.local, f.offset, bytes, seq !== next);
    if (seq === next) f.offset += bytes.length;
  } else {
    if (f.offset !== f.size) throw sendBad("upload-interrupted", "Finish the upload first.", 409);
    f.done = true;
  }
  a.touched = Date.now();
  disk.write(ALBUMS, bytesOf(list));
  return { next: Math.ceil(f.offset / SLOT_BYTES), done: f.done };
}
export function albumTransfer(owner: string, transfer: string, action: "chunk" | "offset" | "finish", seq?: number, bytes?: Buffer) {
  return uploadStep(owner, transfer, action, seq, bytes);
}

// Both endpoints derive their own previews from the checked originals. A
// restricted decoder can still keep an opaque HEIC with a valid container.
async function checkOriginal(f: Slot) {
  const sha = await digest(disk, f.local, f.size);
  if (f.sha && f.sha !== sha) throw bad("Incomplete file.");
  f.sha = sha;
  if (f.mime === "image/heic" || !f.mime.startsWith("image/")) {
    if (!checkContainer(disk, f.local, f.mime, f.size)) throw sendBad("file-type", "Check the file.", 400);
    if (f.mime !== "image/heic" || !await canDecodeHeic()) return;
  }
  return thumbnail(disk, f.local, f.mime);
}

const finalizing = new Set<string>();
async function albumAction(id: string, sender: string, v: any, turn: Turn, signal?: AbortSignal) {
  try {
    linkFor(null, id);
    if (!obj(v) || typeof v.operation !== "string" || !operationId.test(v.operation)) return refused("send-changed");
    const key = hash(["album", sender, v.operation]), file = receiptName(id, key.slice(0, 2));
    const saved = () => {
      const r = readJson(file);
      if (r !== undefined && (!obj(r) || r.v !== 1 || !obj(r.entries))) throw bad(UNREADABLE, 503);
      return r?.entries ?? {};
    };
    const prior = saved()[key];
    const note = albumNote(v.note ?? "");
    if (note === null) return refused("text-length");
    const files = checkedFiles(v.files);
    const input = hash([note, files.map(fileFields)]);
    if (prior) {
      // The initial phone build saved the same three fields in a different order.
      const legacy = hash([note, files.map(({ name, size, mime }) => ({ name, size, mime }))]);
      if (prior.input !== input && prior.input !== legacy) return refused("send-changed");
      if (prior.result.status !== "accepted") return prior.result;
      const link = linkFor(null,id);
      const row = itemOf(new Tx(), link, prior.result.msg ?? prior.result.item?.id, i => i.dir === "out");
      if (!row) throw bad(UNREADABLE, 503);
      if (row.undo) return { status: "accepted", item: itemView(row,link) };
      return { status: "accepted", item: { ...itemView(row,link), out: { state: "queued" } } };
    }
    if (v.action === "result") return { status: "unknown" };
    sweepAlbums(Date.now());
    const list = jobs();
    let a = list.find(j => j.stage === "upload" && j.link === id && j.owner === sender && j.input === key);
    if (a && (a.note !== note || hash(a.files.map(fileFields)) !== hash(files.map(fileFields))))
      return refused("send-changed");
    if (v.action === "cancel") {
      if (a) {
        disk.write(ALBUMS, bytesOf(list.filter(j => j !== a)));
        eraseSlots(a.files);
      }
      return { status: "cancelled" };
    }
    const l = albumLink(id, a?.fp);
    if (!l.albums) return refused("single-only");
    if (v.action === "begin") {
      if (!a) {
        a = { stage: "upload", link: id, fp: l.fp, msg: mc.newId(), note, at: Date.now(), touched: Date.now(),
          files, owner: sender, input: key, cursor: 0 };
        admit(list, a);
        disk.write(ALBUMS, bytesOf(list));
      }
      return { status: "ready", slots: a.files.map(f => ({ id: f.id, transfer: f.local, offset: f.offset, done: f.done })) };
    }
    if (!a) return refused("upload-interrupted");
    const job = a;
    if (v.action === "part" && sender.startsWith("owner:") && typeof v.data === "string") {
      const bytes = Buffer.from(v.data, "base64");
      if (bytes.toString("base64") !== v.data) return refused("file-read");
      const f = job.files.find(f => f.local === v.transfer);
      if (!f) return refused("upload-interrupted");
      const r = uploadStep(sender, v.transfer, "chunk", v.seq, bytes, id);
      return r.next * SLOT_BYTES >= f.size ? uploadStep(sender, v.transfer, "finish", undefined, undefined, id) : r;
    }
    if (v.action !== "finish" || job.files.some(f => !f.done)) return refused("upload-interrupted");
    if (finalizing.has(job.msg)) return { status: "uncertain" };
    finalizing.add(job.msg);
    try {
      space(list);
      const previews = new Map<string, Buffer>();
      for (const f of job.files) {
        const bytes = await checkOriginal(f);
        f.preview = !!bytes;
        if (bytes) previews.set(f.local, bytes);
      }
      if (!stillOn(turn) || signal?.aborted) return { status: "uncertain" };
      if (!albumLink(id, job.fp).albums) throw sendBad("single-only", "Send one file at a time.", 409);
      const latest = jobs();
      const at = latest.findIndex(j => j.msg === job.msg && j.stage === "upload" && j.owner === sender);
      if (at < 0 || Date.now() - latest[at].touched > albumLife) return refused("upload-interrupted");
      space(latest);
      for (const [local, bytes] of previews) disk.write(thumb(local), bytes);
      job.stage = "send"; job.at = job.touched = Date.now();
      latest[at] = job;
      return change(t => {
        const link = linkFor(t,id);
        const item = itemView(addItem(t, link, { id: job.msg, dir: "out", kind: "share", at: job.at,
          operation: { key, input }, share: albumShare(job.files, job.note), album: job.files, out: { state: "queued" } }),link,true);
        const result = { status: "accepted", item };
        // Do not make the receipt a second archive of the caption and filenames.
        t.files.set(file, { v: 1, entries: { ...saved(), [key]: { input, result: { status: "accepted", msg: item.id } } } });
        t.files.set(ALBUMS, latest);
        t.after.push(() => nudgeFiles(id));
        return result;
      }, true);
    } catch (error: any) {
      // A failed journal may already contain an acceptance. Never replace that
      // uncertainty with a refusal. Definitive pre-commit failures are replayable.
      if (error instanceof ContentError && !refusalOf(error)) throw error;
      const result = refused(refusalOf(error) ??
        (error?.code === "ENOSPC" || error?.code === "EDQUOT" ? "storage" : "file-read"));
      if (!stillOn(turn) || signal?.aborted) return { status: "uncertain" };
      linkFor(null, id);
      const list = jobs(), current = list.find(j => j.link === id && j.msg === job.msg && j.owner === sender && j.stage === "upload");
      if (!current) return refused("upload-interrupted");
      return change(t => {
        t.files.set(file, { v: 1, entries: { ...saved(), [key]: { input, result } } });
        t.files.set(ALBUMS, list.filter(j => j !== current));
        t.after.push(() => eraseSlots(current.files));
        return result;
      }); // Releasing a reservation must work even when the allowance is exhausted.
    } finally { finalizing.delete(job.msg); }
  } catch (error: any) {
    if (refusalOf(error)) return refused(refusalOf(error)!);
    if (error?.code === "ENOSPC" || error?.code === "EDQUOT") return refused("storage");
    if (error instanceof ContentError) throw error;
    return refused("file-read");
  }
}
function fileFields({ name, mime, size }: Slot) { return { name, mime, size }; }
function albumRead(id: string, msg: string, u: URL, signal?: AbortSignal) {
  const l = linkFor(null, id);
  if (u.searchParams.get("preview") === "1" && (l.mismatch || unconfirmed.has(id)))
    throw bad("Check this connection first.", 409);
  const row = itemOf(new Tx(), l, msg, i => i.kind === "share");
  if (!row) throw bad("That file couldn’t be found.", 404);
  const offset = u.searchParams.has("offset") ? num(u, "offset") : 0;
  const length = u.searchParams.has("length") ? num(u, "length") : CHUNK;
  if (offset === undefined || !length || length > CHUNK) throw bad("Check the file range.");
  if (u.searchParams.get("preview") === "1" && !row.album && row.id === u.searchParams.get("file")) return singleStill(id, msg, offset, length, signal);
  return readSlot(l, row, u.searchParams.get("file"), offset, length, u.searchParams.get("preview") === "1");
}
// A picture sent on its own has no still kept beside it: it's made when a screen asks, one at a time, and never stored.
// The row is looked up again after the wait, so one taken back (or a link that changed) meanwhile gives nothing.
const stills = stillLine(60); // (a chat's page and a second screen's)
async function singleStill(id: string, msg: string, offset: number, length: number, signal?: AbortSignal) {
  if (offset < 0 || offset >= THUMB_BYTES) throw bad("Check the file range.", 416); // (no still is ever that long)
  const find = () => {
    const l = linkFor(null, id), row = itemOf(new Tx(), l, msg, i => i.kind === "share");
    if (l.mismatch || unconfirmed.has(id)) throw bad("Check this connection first.", 409);
    if (!row?.share?.size || !row.share.mime?.startsWith("image/") || row.share.size > ALBUM_BYTES) throw bad("That file couldn’t be found.", 404);
    return { l, row, size: row.share.size, mime: row.share.mime };
  };
  const { l, row } = find();
  const bytes = await stills(l.id + "/" + row.dir + "/" + row.id, async () => {
    const { l, row, size, mime } = find();
    if (mime === "image/heic" && !await canDecodeHeic()) throw bad("No preview is available.", 404);
    const parts: Buffer[] = [];
    for (let at = 0; at < size; at += PART) {
      const data = readJson(mediaName(l.id, row.dir, row.id, at / PART));
      if (typeof data !== "string") throw bad("No preview is available.", 404);
      parts.push(Buffer.from(data, "base64"));
    }
    return thumbnailOf(Buffer.concat(parts), mime).catch(() => { throw bad("No preview is available.", 404); });
  }, signal);
  if (!bytes) throw bad("Too many pictures at once. Try again in a moment.", 503);
  find();
  if (offset >= bytes.length) throw bad("Check the file range.", 416);
  const data = bytes.subarray(offset, offset + length);
  return { offset: offset + data.length, size: bytes.length, mime: "image/jpeg", data: data.toString("base64") };
}
function readSlot(l: Link, row: Item, file: string | null, offset: number, length: number, preview: boolean) {
  const f = row.album?.find(f => f.id === file);
  if (!row.album && row.id === file && !preview && row.share?.size && offset < row.share.size) {
    const bytes = Buffer.alloc(Math.min(length, row.share.size - offset));
    for (let n = 0; n < bytes.length;) {
      const at = offset + n, data = readJson(mediaName(l.id, row.dir, row.id, Math.floor(at / PART)));
      if (typeof data !== "string") throw bad("That file is incomplete.", 409);
      const count = Buffer.from(data, "base64").copy(bytes, n, at % PART);
      if (!count) throw bad("That file is incomplete.", 409);
      n += count;
    }
    return { offset: offset + bytes.length, size: row.share.size, mime: row.share.mime, data: bytes.toString("base64") };
  }
  if (!f || (preview && !f.preview)) throw bad("That file couldn’t be found.", 404);
  const name = preview ? thumb(f.local) : blob(f.local), size = preview ? disk.size(name) : f.size;
  if (preview && !size) throw bad("No preview is available.", 404);
  if (offset < 0 || offset >= size) throw bad("Check the file range.", 416);
  try {
    const data = disk.range(name, offset, Math.min(length, size - offset));
    return { offset: offset + data.length, size, mime: preview ? "image/jpeg" : f.mime, data: data.toString("base64") };
  } catch (error: any) {
    if (preview && error?.code === "ENOENT") throw bad("No preview is available.", 404);
    throw error;
  }
}

// One window of immutable files, never in Out. Only a peer-signed cursor advances
// it. A stable envelope ID per position bounds retries in an offline relay mailbox.
const WINDOW = 12;
const fileReplies = new Map<string, { msg: string; env: mc.Envelope }>();
const retryFiles = new Map<string, number>();
// The relay keeps the first copy of a window for an OS that is away, so offering it again gains nothing until a copy is
// lost. Each unanswered offer doubles the wait, up to a quarter of an hour; any signed answer starts over.
const RETRY = forTest("BWOS_ALBUM_RETRY") || 5000, RETRY_MOST = 15 * 60_000;
const retryWait = new Map<string, number>();
const pumping = new Set<string>();
const verifying = new Set<string>();
function nudgeFiles(id: string) {
  if (!features.on("messages")) return;
  const l = linkFor(null, id);
  if (l.handle) scheduleFileSync();
  else if (l.role === "host") wake(id);
  else if (!pumping.has(id)) background("Private files", pumpFiles(id));
}
function hasWindow(id: string) {
  return fileReplies.has(id) || ((retryFiles.get(id) ?? 0) <= Date.now() &&
    jobs().some(a => a.link === id && a.stage === "send"));
}
function manifest(a: Album) {
  return { msg: a.msg, sent: a.at, note: a.note, files: a.files.map(f => ({
    ...fileFields(f), id: f.id, sha: f.sha
  })) };
}
function fileEnvelope(l: Link, fields: Record<string, unknown>, position: unknown) {
  return sealOne(l, "album", fields, Date.now(), { dryRun: true,
    id: "album1_" + hash([l.id, myFp(), position]).slice(0, 48) });
}
function sendWindow(l: Link) {
  const box = l.boxes.at(-1);
  if (!l.albums || !albumActive(l) || !box || !boxAlive(box, Date.now())) return [];
  const answer = fileReplies.get(l.id);
  const batch = answer ? [answer.env] : [];
  fileReplies.delete(l.id);
  if ((retryFiles.get(l.id) ?? 0) > Date.now()) return batch;
  const a = jobs().find(j => j.link === l.id && j.fp === l.fp && j.stage === "send");
  if (!a || Date.now() - a.at > MAX_AGE) return batch;
  handed(l.id, a.msg);
  const plan = manifest(a), tag = hash(plan);
  batch.push(fileEnvelope(l, { plan, start: a.cursor }, [tag, "plan", a.cursor]));
  let offset = a.cursor;
  for (const f of a.files) {
    if (offset >= f.size) { offset -= f.size; continue; }
    while (offset < f.size && batch.length <= WINDOW) {
      const data = disk.range(blob(f.local), offset, Math.min(PART, f.size - offset));
      batch.push(fileEnvelope(l, { tag, msg: a.msg, file: f.id, offset, data: data.toString("base64") }, [tag, f.id, offset]));
      offset += data.length;
    }
    offset = 0;
  }
  const wait = Math.min((retryWait.get(l.id) ?? RETRY / 2) * 2, RETRY_MOST);
  retryWait.set(l.id, wait);
  retryFiles.set(l.id, Date.now() + wait);
  return batch;
}
function answerFiles(l: Link, a: Album, start: number, complete: boolean, failed = false) {
  const fields = { msg: a.msg, tag: a.input, start, next: failed ? 0 : a.cursor, complete, ...(failed && { failed }) };
  fileReplies.set(l.id, { msg: a.msg, env: fileEnvelope(l, fields, fields) });
  if (l.handle) scheduleFileSync();
}
function takeProgress(l: Link, m: Record<string, any>) {
  const list = jobs(), a = list.find(j => j.link === l.id && j.stage === "send" && j.msg === m.msg);
  if (!a || a.fp !== l.fp || a.cursor !== m.start || !Number.isSafeInteger(m.next) || m.next < 0 ||
      m.next > total(a) || m.tag !== hash(manifest(a)) || typeof m.complete !== "boolean" ||
      m.complete !== (m.next === total(a))) return;
  if (m.failed !== undefined && (m.failed !== true || m.complete || m.next !== 0)) return;
  retryWait.delete(l.id);
  if (m.complete || m.failed) {
    change(t => {
      const row = itemOf(t, l, a.msg, i => i.dir === "out");
      if (!row?.out) throw bad(UNREADABLE, 503);
      if (m.failed) {
        row.out.state = "failed";
        row.out.why = "Their OS couldn’t save these files. Choose the files again and try sending them.";
      } else {
        row.out.state = "delivered";
        row.out.deliveredAt ??= Date.now();
      }
      t.files.set(ALBUMS, list.filter(j => j !== a));
      t.after.push(() => changed(l.id));
    });
  } else {
    a.cursor = m.next;
    disk.write(ALBUMS, bytesOf(list));
  }
  if (m.failed || m.next !== m.start) retryFiles.delete(l.id);
  if (l.handle && hasWindow(l.id)) scheduleFileSync();
}
function receivePlan(l: Link, plan: any, start: number) {
  if (!obj(plan) || typeof plan.msg !== "string" || !mc.ID.test(plan.msg) || !posInt(plan.sent) ||
      plan.sent < Date.now() - MAX_AGE || plan.sent > Date.now() + FUTURE ||
      textOf(plan.note, LIMITS.note, { lines: true, empty: true }) !== plan.note ||
      !Number.isSafeInteger(start) || start < 0) return;
  let files: Slot[];
  try { files = checkedFiles(plan.files); }
  catch (e) {
    if (e instanceof SendRefused && e.reason !== "storage" && e.reason !== "upload-busy") return;
    throw e;
  }
  const ids = new Set<string>();
  for (const [i, f] of files.entries()) {
    const { id, sha } = plan.files[i];
    if (typeof id !== "string" || !mc.ID.test(id) || ids.has(id) || typeof sha !== "string" ||
        !/^[0-9a-f]{64}$/.test(sha)) return;
    ids.add(id);
    f.id = id; f.sha = sha;
  }
  const tag = hash(plan);
  sweepAlbums(Date.now());
  const list = jobs(), existing = list.find(j => j.stage === "receive" && j.link === l.id && j.msg === plan.msg);
  if (existing) return existing.fp === l.fp && existing.input === tag ? existing : undefined;
  const a: Album = { link: l.id, fp: l.fp, files, note: plan.note, at: plan.sent, touched: Date.now(),
    stage: "receive", owner: "", input: tag, cursor: 0, windowStart: start, msg: plan.msg };
  const prior = itemOf(new Tx(), l, plan.msg, () => true);
  if (prior) {
    if (prior.dir === "in" && prior.album && (prior.albumTag ?? hash(manifest({ ...a, files: prior.album, note: prior.share?.note ?? "", at: prior.at }))) === tag) {
      a.cursor = total(a);
      answerFiles(l, a, start, true);
    }
    return;
  }
  // A new set counts against the hour's allowance like any other message
  // from this contact. Offers of one already known returned above.
  if (!rate(l.id, 1)) throw sendBad("upload-busy", "Finish another upload first.", 409);
  admit(list, a);
  disk.write(ALBUMS, bytesOf(list));
  return a;
}
async function verifyFiles(l: Link, a: Album, start: number) {
  const turn = turnNow(), key = a.files[0].local;
  if (verifying.has(key)) return;
  verifying.add(key);
  try {
    for (const f of a.files) {
      const preview = await checkOriginal(f);
      if (!stillOn(turn)) throw bad(SWITCHED_OFF, 409);
      if (!jobs().some(j => j.files[0].local === key)) return;
      f.preview = !!preview;
      if (preview) disk.write(thumb(f.local), preview);
    }
    const list = jobs(), current = list.find(j => j.files[0].local === key);
    if (!current) return;
    if (!albumLink(l.id, l.fp).albums || Date.now() - current.touched > albumLife) throw bad("This upload ended.");
    space(list);
    change(t => {
      const link = linkFor(t, a.link);
      // A text or share could have arrived during the asynchronous decode.
      if (itemOf(t, link, a.msg, () => true)) throw bad("This message is already here.");
      addItem(t, link, { id: a.msg, dir: "in", kind: "share", at: a.at, album: a.files, albumTag: a.input, share: albumShare(a.files, a.note) });
      t.book(l.id).seen[a.msg] = a.at;
      t.files.set(ALBUMS, list.filter(j => j !== current));
      noticeAfter(t, link, a.msg, link.name + " shared something");
    }, true);
    answerFiles(l, a, start, true);
    nudgeFiles(l.id);
  } catch {
    // Re-read after awaits. A broken journal blocks reads until recovery: never
    // erase an original that might already be committed to the thread.
    const list = jobs(), current = list.find(j => j.files[0].local === key);
    if (!current) return;
    disk.write(ALBUMS, bytesOf(list.filter(j => j !== current)));
    eraseSlots(current.files);
    if (stillOn(turn) && albumActive(linkFor(null, l.id))) {
      answerFiles(l, a, start, false, true);
      nudgeFiles(l.id);
    }
  } finally { verifying.delete(key); }
}
// A relay page may contain several windows, half a window, or progress
// interleaved with parts. Commit a contiguous prefix before acknowledging it.
// The direct door still accepts only one bounded window.
function receiveWindow(id: string, batch: unknown[], acknowledge?: (index: number) => void) {
  const l = albumLink(id);
  if (!l.albums || !Array.isArray(batch) || batch.length > (acknowledge ? 100 : WINDOW + 2)) return;
  let active: Album | undefined, start = 0, before = 0;
  let accepted: number[] = [];
  // A set this OS has no slot or room for is let go with its parts. The
  // relay hands every contact's mail through one page in arrival order, so
  // mail left there for one contact hides everyone else's. The sender offers
  // an unanswered window again by itself.
  const refused = new Set<string>();
  function flush() {
    const a = active, indices = accepted;
    active = undefined;
    accepted = [];
    if (!a) return;
    if (a.cursor > before || a.windowStart !== start) {
      const list = jobs(), index = list.findIndex(j => j.files[0].local === a.files[0].local);
      if (index < 0) return;
      if (a.cursor > before) a.touched = Date.now();
      a.windowStart = start;
      list[index] = a;
      disk.write(ALBUMS, bytesOf(list));
    }
    // No answer for a window refused whole: a "nothing new" answer has the
    // sender offer it again at once, and the relay no longer holds a copy to
    // absorb that. Unanswered, it comes back less and less often.
    if (a.cursor >= total(a)) background("Checking private files", verifyFiles(l, a, start));
    else if (a.cursor > before || !a.msg || !refused.has(a.msg)) answerFiles(l, a, start, false);
    if (acknowledge) indices.forEach(acknowledge);
  }
  // Plans precede their parts in the relay FIFO. A deferred plan stays
  // ahead of later pages. Keep its parts together on this page too.
  const waiting = new Set<string>();
  for (const [i, raw] of batch.entries()) {
    const drop = () => acknowledge?.(i);
    const env = mc.envelopeOf(raw);
    if (!env || env.link !== id || !env.id.startsWith("album1_")) { drop(); continue; }
    let m;
    try { m = plainJson(mc.open(env, boxPriv, l.sign).body); }
    catch (e) {
      if (!acknowledge || !(e instanceof mc.SealError || e instanceof RangeError)) throw e;
      drop();
      continue;
    }
    if (!m || m.kind !== "album" || m.v !== 1 || m.link !== id || m.id !== env.id || m.from !== l.fp || m.to !== myFp()
        || !posInt(m.n) || !posInt(m.at) || m.at < Date.now() - MAX_AGE || m.at > Date.now() + FUTURE) {
      drop();
      continue;
    }
    try {
      if ("next" in m) {
        takeProgress(l, m);
        acknowledge?.(i);
        continue;
      }
      if ("plan" in m) {
        flush();
        start = m.start;
        active = receivePlan(l, m.plan, start);
        if (!active) {
          // Already committed or definitively rejected by receivePlan.
          drop();
          continue;
        }
        before = active.cursor;
        accepted.push(i);
        continue;
      }
      if (typeof m.data !== "string" || typeof m.msg !== "string" || typeof m.tag !== "string" ||
          !Number.isSafeInteger(m.offset) || m.offset < 0 || m.offset % PART) { drop(); continue; }
      if (refused.has(m.msg)) { drop(); continue; }
      if (waiting.has(m.msg)) continue;
      if (!active || m.msg !== active.msg || active.input !== m.tag) {
        flush();
        if (!acknowledge) continue;
        // A prior page must have saved the receive job before acknowledging its plan.
        active = jobs().find(j => j.stage === "receive" && j.link === id && j.fp === l.fp && j.msg === m.msg && j.input === m.tag);
        if (!active) { drop(); continue; }
        before = active.cursor;
        start = active.windowStart ?? before; // older receive jobs only stored the cursor
      }
      const f = active.files.find(f => f.id === m.file);
      if (!f || m.offset >= f.size) { drop(); continue; }
      const data = Buffer.from(m.data, "base64");
      if (data.length !== Math.min(PART, f.size - m.offset) || data.toString("base64") !== m.data) { drop(); continue; }
      if (m.offset < f.offset) { accepted.push(i); continue; }
      if (f.offset !== m.offset || f !== active.files.find(f => f.offset < f.size)) { drop(); continue; }
      if (active.cursor === before) space(jobs());
      appendPart(disk, f.local, f.offset, data);
      f.offset += data.length;
      active.cursor += data.length;
      accepted.push(i);
    } catch (error) {
      if (!acknowledge) throw error;
      const msg = m.plan?.msg ?? m.msg, full = refusalOf(error);
      if (full === "upload-busy" || full === "storage") {
        if (typeof msg === "string") refused.add(msg);
        drop();
        continue;
      }
      // Do not mistake a failed append for an orphan or a gap.
      if (typeof msg === "string") waiting.add(msg);
    }
  }
  flush();
}
async function pumpFiles(id: string) {
  if (pumping.has(id)) return;
  pumping.add(id);
  const turn = turnNow();
  try {
    do {
      const l = albumLink(id);
      if (!l.albums || !l.host || !stillOn(turn)) break;
      const result = await doorCall(targetOf(l), "/albums", { batch: sendWindow(l) }, { signal: turn.signal });
      if (!stillOn(turn) || !result.signed || result.data?.state !== "active") break;
      receiveWindow(id, result.data.batch);
      await sleep(forTest("BWOS_ALBUM_DELAY") || 10);
    } while (hasWindow(id));
  } finally { pumping.delete(id); }
}

// A slow upload request must not occupy the sync guard used by text. The existing
// relay accepts ordinary signed sync calls with no decisions or mailbox acks. Only
// the normal sync consumes their replies and acknowledges incoming mail. At most
// one request every two seconds across all links (30/min including progress).
let fileTimer: NodeJS.Timeout | undefined, fileRequest: AbortController | undefined;
let fileNext = 0, fileLink = 0;
function stopFileSync() {
  clearTimeout(fileTimer);
  fileTimer = undefined;
  fileRequest?.abort();
  fileRequest = undefined;
}
function scheduleFileSync() {
  if (fileTimer || fileRequest || !features.on("messages") || configuring || profile().mode === "local") return;
  const links = loadLinks().links.filter(l => l.handle && l.albums && albumActive(l));
  if (!links.some(l => hasWindow(l.id))) return;
  fileTimer = setTimeout(() => {
    fileTimer = undefined;
    void pushFiles().catch(() => { /* The ordinary poll retries from durable progress. */ });
  }, Math.max(10, fileNext - Date.now()));
  fileTimer.unref();
}
async function pushFiles() {
  if (fileRequest || !features.on("messages") || configuring || profile().mode === "local") return;
  const links = loadLinks().links.filter(l => l.handle && albumActive(l));
  for (let i = 0; i < links.length; i++) {
    const l = links[fileLink++ % links.length];
    if (!l.albums || !hasWindow(l.id) || loadOut(l.id).items[0]?.env) continue; // texts first on this link
    const send = sendWindow(l);
    if (!send.length) continue;
    const request = fileRequest = new AbortController();
    fileNext = Date.now() + 2000;
    try {
      await relay("sync", { decisions: [], send, ack: [], box: myBox(), active: false }, turnNow(), request.signal);
    } finally {
      if (fileRequest === request) { fileRequest = undefined; scheduleFileSync(); }
    }
    return;
  }
}
