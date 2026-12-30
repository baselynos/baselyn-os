// A Crew step's picture, for the chat to draw under that step (src/views/chat-steps.tsx; which pictures a step has is
// src/lib/step-pictures.ts, the one reader the history and this route share). A step's arguments are written by the model,
// so a path there is untrusted: a picture is served only when all of these hold.
//   • It's in a step of that chat: Hermes' own database (read-only) has a call in that chat, or an earlier part of its
//     compression chain, and that call's own saved result (the two share the call's id), that names exactly that path as
//     a picture, read by the history's own rule (a bridged call is the call inside it; a screenshot only from a browser
//     tool's own structured result). What a call was given to look at counts from the call alone; what it made, or its
//     screenshot, only from its result, and not when the call didn't work. A result with no call of its own in the chat
//     names nothing, whatever tool name it carries. A path that's only written somewhere in the chat (a reply, a command,
//     a page) doesn't count; another chat's step doesn't either.
//   • It's still what the step saw: a file changed after the step that named it (its modified time later than the step's
//     saved result, or its call when it has none yet, by more than a few seconds) isn't kept any more.
//   • It passes the chat's file rules (server/blocked.ts, as server/linked.ts asks them): never logins, keys, secrets,
//     databases, browser profiles (Web's Chrome and the crew's Camofox), system folders, the phone line's folders or one
//     of the OS's own private files, by the path as written, by that path made plain, and by where it really is. Its
//     folder is resolved, and the file itself is then opened once by name in it with no link anywhere (files.ts openReal):
//     a link out is refused, whatever it leads to; a second name (a hard link) too, before anything else is looked at.
//     Every check after that is on what was opened.
//   • It really is a picture by its first bytes (PNG, JPEG, GIF or WebP, whatever it's called), more than its header, no
//     bigger than MAX, and no wider or taller than MAX_SIDE nor more than MAX_PIXELS by its own header.
//   • The owner asks, signed in as the owner: the route refuses any Authorization header and any other sign-in.
// A picture Hermes has since cleared (its image cache keeps a day) falls back to the Library's copy when the OS captured
// one and the copy is provably that picture (server/library.ts capturedCopy: its sidecar names this file, and its bytes
// match the SHA-256 recorded when it was taken, checked first), checked the same way. Web addresses are never fetched
// here; the page shows them as links. Read-only: nothing here writes.
//
// One ask reads at most LOOKUP_ROWS rows and LOOKUP_BYTES of a chat (all the parts of its chain together); what's past
// that is unknown to that ask ("can't be shown") and read on the next. What's been read of each chat is kept between asks,
// up to CACHE_BYTES in all.
//
// A turn the OS streams (server/comms.ts stream) gets its steps' pictures as it goes (liveSteps): Hermes' own step events
// (v0.23.6, gateway/platforms/api_server.py) carry the tool's name and a short preview, never a call id, and a step's
// "completed" comes only after Hermes has saved its result (agent/tool_executor.py: "projects AFTER the canonical append
// + flush"). So the pictures come from the rows Hermes saved for this turn (after the newest row there was when the turn
// was sent), each call paired with its own result by id exactly as above, and are handed to the page by the order the
// steps started (Hermes starts a batch's calls in their saved order, behind its start-order gate), each start matched to
// the next saved call of the same tool (a call Hermes refused before it started has no start). The stream's own words
// never name a picture.
import { existsSync, readSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, normalize } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { chatChain, didntWork, stateDb } from "./comms.ts";
import { blocked } from "./blocked.ts";
import { lineFolder } from "./linked.ts";
import { openReal, type OpenedFile } from "./files.ts";
import { capturedCopy } from "./library.ts";
import { STORED_CONTENT_SQL, storedContent } from "./chat-blocks.ts";
import { LIVE_PICTURES, RESULT_TOOLS, plainPicturePath, resultText, stepPictures, unwrapBridge, type StepPictures } from "../src/lib/step-pictures.ts";

/** The biggest picture a step tile is drawn from, in bytes, and by its own header. */
export const MAX = 20 * 1024 * 1024;
export const MAX_SIDE = 12_000, MAX_PIXELS = 64_000_000;

/** kept: there, and drawn from the file itself; copy: Hermes cleared it, drawn from the Library's copy; gone: not there
 *  (or changed since its step) and no copy; big: over MAX or its size limits; hidden: anything else (not in this chat's
 *  steps, blocked, a link, not a picture, unknown so far). */
export type PictureState = "kept" | "copy" | "gone" | "big" | "hidden";
export type Found = { state: PictureState; file?: OpenedFile; mime?: string; width?: number; height?: number };

/** The plain words the page shows for a picture it can't draw, by state (the step lines' own noun: "image"). */
export const WORDS: Record<Exclude<PictureState, "kept" | "copy">, string> = {
  gone: "This image isn't kept any more.",
  big: "This image is too big to show here.",
  hidden: "This image can't be shown here.",
};

const SID = /^[A-Za-z0-9_.-]{1,128}$/;
/** What one ask reads of a chat at most, all the parts of its chain together. */
export const LOOKUP_ROWS = 20_000, LOOKUP_BYTES = 32 * 1024 * 1024;
/** What's kept of what's been read, all chats together. */
export const CACHE_BYTES = 8 * 1024 * 1024;
// a call row's size and a result's that are read at all (a stored screenshot result carries the picture itself for the
// model, a few MB; a picture step's text is small), rows a query takes, empty results looked at again, chats kept
const ROWS_PER_PASS = 4000, MAX_CALL_ROW = 256 * 1024, MAX_RESULT_ROW = 16 * 1024 * 1024, RECHECK = 200, READS_MAX = 64;
// how much later than its step a file may be written and still be that step's (Hermes writes a picture, then saves the
// row), and the biggest Library copy that's hashed to prove it
const SLACK_S = 5, HASH_MAX = 64 * 1024 * 1024;

type Budget = { rows: number; bytes: number };
const budget = (): Budget => ({ rows: LOOKUP_ROWS, bytes: LOOKUP_BYTES });
type Row = { id: number; session_id: string; role: string; tool_calls: string | null; tn: number | null; tool_call_id: string | null; tool_name: string | null; n: number | null; timestamp: unknown };
const COLS = `id, session_id, role, case when length(tool_calls) <= ${MAX_CALL_ROW} then tool_calls end as tool_calls, length(tool_calls) as tn,
  tool_call_id, tool_name, length(cast(content as blob)) as n, timestamp`;
const STEP_ROWS = "(role = 'tool' or (role = 'assistant' and tool_calls is not null))";
const seconds = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
// each call in a row: its name and arguments as Hermes saved them, and its ids (`id`, and `call_id` where the model gave one)
function callsIn(row: Row) {
  let list: unknown;
  try { list = JSON.parse(row.tool_calls ?? ""); } catch { return []; }
  const out: { step: { name: string; args: unknown }; ids: string[] }[] = [];
  for (const c of Array.isArray(list) ? list : []) {
    const name = c?.function?.name;
    if (typeof name !== "string") continue;
    out.push({ step: { name, args: c.function.arguments ?? null }, ids: [...new Set([c.id, c.call_id].filter((x): x is string => typeof x === "string" && !!x))] });
  }
  return out;
}
// a row's cost to a budget: one row, and the bytes read of it (a call row's calls; a result's content, when it's read)
function afford(b: Budget, bytes: number) {
  if (b.rows < 1 || b.bytes < bytes) return false;
  b.rows--; b.bytes -= bytes;
  return true;
}

// ── what's been read of each chat id (each part of a compression chain on its own) ──
// Rows are only ever added, so each read takes the rows after the last one seen (an empty result row, which Hermes may
// fill in later, is looked at again). `calls`: the calls still waiting for their result, by id (the latest call with an
// id is the one its result answers; one answered is let go). `paths`: every picture path a step named, with the time of
// the newest step that did.
type Waiting = { name: string; inputs: string[]; ids: string[]; size: number };
type Read = { last: number; calls: Map<string, Waiting>; paths: Map<string, number>; empty: Set<number>; bytes: number };
const reads = new Map<string, Read>();
/** What's kept of what's been read, in bytes (about). */
export const cacheBytes = () => { let n = 0; for (const r of reads.values()) n += r.bytes; return n; };

function readSession(db: DatabaseSync, key: string, id: string, b: Budget): Read {
  let r = reads.get(key);
  if (r) reads.delete(key); // (kept newest-last, for the bounds)
  else r = { last: 0, calls: new Map(), paths: new Map(), empty: new Set(), bytes: 0 };
  reads.set(key, r);
  const at = (path: string, ts: number) => {
    const was = r.paths.get(path);
    if (was === undefined) r.bytes += path.length * 2 + 48;
    if (was === undefined || ts > was) r.paths.set(path, ts);
  };
  const content = db.prepare(`select ${STORED_CONTENT_SQL} from messages where id = ?`);
  // one row; false when the budget can't take it (it's read on the next ask)
  const take = (row: Row): boolean => {
    if (row.role === "assistant") {
      if (!afford(b, row.tool_calls ? row.tn ?? 0 : 0)) return false;
      const ts = seconds(row.timestamp);
      for (const { step, ids } of callsIn(row)) {
        const inputs = stepPictures(step).files; // what it was given: from the call alone
        for (const f of inputs) at(f, ts);
        if (!ids.length) continue;
        const w: Waiting = { name: unwrapBridge(step).name, inputs, ids, size: 0 };
        w.size = 96 + (w.name.length + ids.join("").length + inputs.join("").length) * 2;
        r.bytes += w.size;
        for (const k of ids) r.calls.set(k, w);
      }
      return true;
    }
    // a result: only by its own call's id, and only once
    const w = row.tool_call_id ? r.calls.get(row.tool_call_id) : undefined;
    const reads = !!w && RESULT_TOOLS.includes(w.name) && !!row.n && row.n <= MAX_RESULT_ROW;
    if (!afford(b, reads ? row.n! : 0)) return false;
    if (!w) { r.empty.delete(row.id); return true; }
    if (RESULT_TOOLS.includes(w.name) && !row.n) { if (r.empty.size < RECHECK) r.empty.add(row.id); return true; } // (filled in later)
    r.empty.delete(row.id);
    for (const k of w.ids) if (r.calls.get(k) === w) r.calls.delete(k);
    r.bytes -= w.size;
    const ts = seconds(row.timestamp);
    for (const f of w.inputs) at(f, ts);
    if (!reads) return true;
    const output = storedContent((content.get(row.id) as { content: unknown } | undefined)?.content);
    if (didntWork(resultText(output))) return true; // a call that didn't work: what it says it made isn't shown
    for (const f of stepPictures({ name: w.name, output }).files) at(f, ts);
    return true;
  };
  if (r.empty.size) {
    const again = db.prepare(`select ${COLS} from messages where id in (${[...r.empty].map(() => "?").join(",")}) order by id`).all(...r.empty) as Row[];
    for (const row of again) if (!take(row)) return r;
  }
  const next = db.prepare(`select ${COLS} from messages where session_id = ? and id > ? and ${STEP_ROWS} order by id limit ?`);
  for (;;) {
    const limit = Math.min(ROWS_PER_PASS, b.rows);
    if (limit < 1) break;
    const got = next.all(id, r.last, limit) as Row[];
    for (const row of got) {
      if (!take(row)) return r;
      r.last = row.id;
    }
    if (got.length < limit) break;
  }
  return r;
}
// over the bounds: the chats read longest ago are let go (read again from the start if asked again)
function trim(keep: string) {
  let total = cacheBytes();
  for (const [k, r] of reads) {
    if (total <= CACHE_BYTES && reads.size <= READS_MAX) break;
    if (k === keep) continue;
    reads.delete(k);
    total -= r.bytes;
  }
}

/** When the newest step of this chat (or an earlier part of its compression chain) that names this path as a picture
 *  was saved (Hermes' time, seconds), or undefined when none does as far as one ask reads. Read-only. */
export function stepTime(profile: string, sid: string, path: string): number | undefined {
  const file = stateDb(profile);
  if (!existsSync(file)) return undefined;
  let db: DatabaseSync | null = null, best: number | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const b = budget();
    for (const id of chatChain(profile, sid)) {
      const key = `${profile}\n${id}`;
      // (past the budget, a part already read still answers from what was read of it)
      const r = b.rows > 0 && b.bytes > 0 ? readSession(db, key, id, b) : reads.get(key);
      const t = r?.paths.get(path);
      if (t !== undefined && (best === undefined || t > best)) best = t;
    }
    trim(`${profile}\n${sid}`);
    return best;
  } catch { // in use just now (never waited for): what was read of the chat already answers
    for (const id of chatChain(profile, sid)) { const t = reads.get(`${profile}\n${id}`)?.paths.get(path); if (t !== undefined && (best === undefined || t > best)) best = t; }
    return best;
  } finally { db?.close(); }
}

/** A picture by its first bytes: its type, or null for anything else (SVG and HTML included: they can carry script). */
export function sniff(head: Uint8Array): string | null {
  const b = Buffer.from(head);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && (b.subarray(0, 6).toString("latin1") === "GIF87a" || b.subarray(0, 6).toString("latin1") === "GIF89a")) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

const HEAD = 32;
/** A picture's width and height by its own header (`head`: its first 32 bytes; a JPEG's frame header is found by walking
 *  its segments from the descriptor, each read whole or not at all), or null when the header doesn't say. */
export function dimensions(fd: number, mime: string, head: Buffer, size: number): { width: number; height: number } | null {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (mime === "image/png") return head.length >= 24 && head.toString("latin1", 12, 16) === "IHDR" ? ok(head.readUInt32BE(16), head.readUInt32BE(20)) : null;
  if (mime === "image/gif") return head.length >= 10 ? ok(head.readUInt16LE(6), head.readUInt16LE(8)) : null;
  if (mime === "image/webp") {
    const chunk = head.toString("latin1", 12, 16);
    if (chunk === "VP8 " && head.length >= 30 && head[23] === 0x9d && head[24] === 0x01 && head[25] === 0x2a) return ok(head.readUInt16LE(26) & 0x3fff, head.readUInt16LE(28) & 0x3fff);
    if (chunk === "VP8L" && head.length >= 25 && head[20] === 0x2f) { const v = head.readUInt32LE(21); return ok((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1); }
    if (chunk === "VP8X" && head.length >= 30) return ok(1 + head.readUIntLE(24, 3), 1 + head.readUIntLE(27, 3));
    return null;
  }
  if (mime === "image/jpeg") {
    let at = 2;
    for (let i = 0; i < 512 && at + 4 <= size; i++) {
      const b = Buffer.alloc(9); // (fresh each time: a short read never leaves an earlier segment's bytes behind)
      if (readSync(fd, b, 0, 2, at) < 2 || b[0] !== 0xff) return null;
      const marker = b[1];
      if (marker === 0xff) { at += 1; continue; } // a fill byte
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; } // markers with no length
      if (marker === 0xd9 || marker === 0xda) return null; // the end, or the picture's data, before any frame header
      const got = readSync(fd, b, 0, 9, at + 2);
      if (got < 2) return null;
      const len = b.readUInt16BE(0);
      if (len < 2) return null;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return len >= 7 && got >= 7 ? ok(b.readUInt16BE(5), b.readUInt16BE(3)) : null;
      at += 2 + len;
    }
    return null;
  }
  return null;
}
// a GIF or a WebP with more than its header: something to draw after it (and a WebP no shorter than it says it is)
function moreThanHead(mime: string, head: Buffer, size: number) {
  if (mime === "image/gif") return size > HEAD;
  if (mime === "image/webp") return size > HEAD && head.readUInt32LE(4) + 8 <= size;
  return true;
}

const plain = (p: string) => !blocked(p) && !lineFolder(p);

/** One file, by the path as written, opened when it may be (the caller closes it), or why not. */
function open(p: string): { state: "kept" | "gone" | "hidden"; file?: OpenedFile } {
  const norm = normalize(p);
  if (!plain(p) || !plain(norm)) return { state: "hidden" };
  // its folder, resolved; then the file itself by name in it, opened with no link anywhere and one name only: the leaf
  // that's checked is the one that's opened
  let leaf: string;
  try { leaf = join(realpathSync(dirname(norm)), basename(norm)); }
  catch (e: any) { return { state: e?.code === "ENOENT" || e?.code === "ENOTDIR" ? "gone" : "hidden" }; }
  if (!plain(leaf)) return { state: "hidden" };
  try { return { state: "kept", file: openReal(leaf, { oneName: true }) }; }
  catch (e: any) { return { state: e?.code === "ENOENT" ? "gone" : "hidden" }; }
}
// written after the step (its time, Hermes' seconds), past the slack
const newer = (file: OpenedFile, at: number) => file.mtime.getTime() / 1000 > at + SLACK_S;

/** What an opened file is: drawn (kept, still open) or why not (closed). */
function inspect(file: OpenedFile): Found {
  try {
    if (file.size > MAX) { file.close(); return { state: "big" }; }
    const head = Buffer.alloc(HEAD);
    const got = head.subarray(0, readSync(file.fd, head, 0, HEAD, 0));
    const mime = sniff(got);
    if (!mime || !moreThanHead(mime, got, file.size)) { file.close(); return { state: "hidden" }; }
    const dims = dimensions(file.fd, mime, got, file.size);
    if (!dims) { file.close(); return { state: "hidden" }; }
    if (dims.width > MAX_SIDE || dims.height > MAX_SIDE || dims.width * dims.height > MAX_PIXELS) { file.close(); return { state: "big" }; }
    return { state: "kept", file, mime, ...dims };
  } catch { file.close(); return { state: "hidden" }; }
}

// the opened file's bytes (exactly the size measured when it was opened), hashed; throws when a read fails
function sha256Of(file: OpenedFile): string {
  const h = createHash("sha256"), buf = Buffer.alloc(1024 * 1024);
  for (let at = 0; at < file.size;) {
    const n = readSync(file.fd, buf, 0, Math.min(buf.length, file.size - at), at);
    if (n <= 0) throw new Error("The file ended early.");
    h.update(buf.subarray(0, n));
    at += n;
  }
  return h.digest("hex");
}

/** A step's picture in this chat: opened when it can be drawn (the caller closes `file`), or why not. */
export function find(profile: string, sid: string, path: string): Found {
  if (!config.hermes.profiles.some((p) => p.id === profile) || !SID.test(sid) || !plainPicturePath(path)) return { state: "hidden" };
  const at = stepTime(profile, sid, path);
  if (at === undefined) return { state: "hidden" };
  const here = open(path);
  if (here.file && !newer(here.file, at)) return inspect(here.file);
  here.file?.close(); // (written after its step: not that step's picture any more)
  if (here.state === "hidden") return { state: "hidden" };
  const gone: Found = { state: "gone" };
  const copy = capturedCopy(path);
  if (!copy) return gone;
  const there = open(copy.path);
  if (!there.file) return { state: there.state === "gone" ? "gone" : "hidden" };
  // the copy is held to its record first: changed in any way (to something too big, or not a picture), it's gone
  const file = there.file;
  let sum: string | null = null;
  try { if (file.size <= HASH_MAX) sum = sha256Of(file); } catch { file.close(); return gone; }
  if (sum !== copy.sha256 || newer(file, at)) { file.close(); return gone; }
  const seen = inspect(file);
  return seen.state === "kept" ? { ...seen, state: "copy" } : seen;
}

// ── a turn the OS streams ──
type Occurrence = { session: string; ids: string[]; name: string; key: string; step: { name: string; args: unknown }; answered: boolean; pics: StepPictures };

/** One turn being sent to this chat: give it every event of Hermes' stream (`event`), and it says which steps' pictures to
 *  hand on (`take`: whole SSE events, each once, again only when a step's pictures changed). Nothing at all when there's no
 *  database to read. */
export function liveSteps(profile: string, sid: string) {
  const out: string[] = [];
  const file = stateDb(profile);
  let mark: number | null = null;
  if (config.hermes.profiles.some((p) => p.id === profile) && SID.test(sid) && existsSync(file)) {
    let db: DatabaseSync | null = null;
    try { db = new DatabaseSync(file, { readOnly: true }); mark = Number((db.prepare("select max(id) as m from messages").get() as { m: unknown })?.m ?? 0) || 0; }
    catch { mark = null; } finally { db?.close(); }
  }
  const starts: string[] = [];          // the tool each step that started is, in the order they started
  const turn: Occurrence[] = [];        // this turn's calls, in the order Hermes saved them
  const empty = new Set<number>();      // results saved empty, looked at again
  const sent = new Map<number, string>();
  let last = mark ?? 0;

  const refresh = () => {
    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const tip = tipOf(db, sid);
      const chain = chatChain(profile, tip);
      const b = budget();
      const content = db.prepare(`select ${STORED_CONTENT_SQL} from messages where id = ?`);
      const take = (row: Row): boolean => {
        if (row.role === "assistant") {
          if (!afford(b, row.tool_calls ? row.tn ?? 0 : 0)) return false;
          for (const { step, ids } of callsIn(row)) {
            const key = `${step.name}\n${typeof step.args === "string" ? step.args : JSON.stringify(step.args)}`;
            // a call carried over into the continuation when Hermes compressed the chat is the same call, not a new one
            if (turn.some((o) => o.session !== row.session_id && o.key === key && o.ids.some((k) => ids.includes(k)))) continue;
            turn.push({ session: row.session_id, ids, name: unwrapBridge(step).name, key, step, answered: false, pics: stepPictures(step) });
          }
          return true;
        }
        const id = row.tool_call_id;
        const o = id ? turn.findLast((x) => !x.answered && x.ids.includes(id)) : undefined;
        const reads = !!o && RESULT_TOOLS.includes(o.name) && !!row.n && row.n <= MAX_RESULT_ROW;
        if (!afford(b, reads ? row.n! : 0)) return false;
        if (!o) { empty.delete(row.id); return true; }
        if (RESULT_TOOLS.includes(o.name) && !row.n) { if (empty.size < RECHECK) empty.add(row.id); return true; }
        empty.delete(row.id);
        o.answered = true;
        if (!reads) return true;
        const output = storedContent((content.get(row.id) as { content: unknown } | undefined)?.content);
        if (!didntWork(resultText(output))) o.pics = stepPictures({ ...o.step, output });
        return true;
      };
      if (empty.size) {
        const again = db.prepare(`select ${COLS} from messages where id in (${[...empty].map(() => "?").join(",")}) order by id`).all(...empty) as Row[];
        for (const row of again) if (!take(row)) return;
      }
      const next = db.prepare(`select ${COLS} from messages where id > ? and session_id in (${chain.map(() => "?").join(",")}) and ${STEP_ROWS} order by id limit ?`);
      for (;;) {
        const limit = Math.min(ROWS_PER_PASS, b.rows);
        if (limit < 1) break;
        const got = next.all(last, ...chain, limit) as Row[];
        let stopped = false;
        for (const row of got) { if (!take(row)) { stopped = true; break; } last = row.id; }
        if (stopped || got.length < limit) break;
      }
      // each step that started, matched to the next saved call of the same tool
      for (let j = 0, i = 0; j < starts.length; j++) {
        while (i < turn.length && turn[i].name !== starts[j]) i++;
        if (i >= turn.length) break;
        const pics = turn[i++].pics;
        if (!pics.files.length && !pics.links.length) continue;
        const data = JSON.stringify({ step: j, pics, ...(tip !== sid ? { chat: tip } : {}) });
        if (sent.get(j) === data) continue;
        sent.set(j, data);
        out.push(`event: ${LIVE_PICTURES}\ndata: ${data}\n\n`);
      }
    } catch {} finally { db?.close(); }
  };
  return {
    event(name: string, data: any) {
      if (mark === null) return;
      if (name === "tool.started") starts.push(unwrapBridge({ name: typeof data?.tool_name === "string" ? data.tool_name : "", args: data?.args }).name);
      else if (name !== "tool.completed" && name !== "tool.failed") return;
      refresh();
    },
    take: () => out.splice(0),
  };
}

// the newest continuation of a chat Hermes compressed (the chat itself when it wasn't)
function tipOf(db: DatabaseSync, sid: string): string {
  try {
    const down = db.prepare("select c.id as id from sessions c join sessions p on p.id = c.parent_session_id where p.id = ? and p.end_reason = 'compression' order by c.started_at desc limit 1");
    let at = sid;
    for (let i = 0; i < 64; i++) {
      const next = (down.get(at) as { id: unknown } | undefined)?.id;
      if (typeof next !== "string" || !SID.test(next) || next === at) break;
      at = next;
    }
    return at;
  } catch { return sid; }
}
