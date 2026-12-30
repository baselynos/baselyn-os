// A family copy: another OS's Family month kept on a family member's own OS (Kira OS keeping the owner's; config
// family.replica; AGENTS.md §6t). There's no calendar here and nothing here reaches the owner's OS: it reaches out to this
// one (server/family-sync.ts there), sends the month as this person's family sign-in sees it there (family-feed.json,
// 600, written whole), and pulls the answers given here (family-copy.json, 600: a numbered list of changes).
// - The owner of this OS answers as that family member: Accept, Not this one (and why), bringing back their own pass,
//   How was it?, adding to the want-to-do list and taking their own off. Each is checked here against what was sent,
//   kept as a change, and shown as on its way until the owner's OS has taken it; there it's checked again, exactly as
//   that person's family sign-in would be, and how it went comes back with the next month (refused, and why).
// - If nothing has come from the owner's OS for FAMILY_STALE_MINUTES, the month says it's catching up and an Accept is
//   held until it does, so an Accept never rests on a month that's out of date. Before the first send it says so.
// - The owner's own controls (adding or changing events, another day, Undo, asking the agent again) aren't here, and
//   agents can't file ideas or plans here: that's all on the owner's OS.
// - The two sync routes (/os/api/family-sync/*) answer only the owner's OS's key, env BWOS_FAMILY_SYNC_KEY: its own key,
//   not an agent key, so the OS's own agent (Alix) stays its only agent and that key opens nothing else here.
// - Notes (AGENTS.md §6t): this OS's own agent may leave a note for the owner when this person asks (kept as a change,
//   like an answer, and taken there), and this person's relay (a script with that agent's key, no agent in it) lists the
//   notes for this person that came with the month and marks each one delivered once it has texted it: kept here at once,
//   so it isn't listed again, and sent back with the next pull. Only while the owner's OS has notes on.
// - Family → Kitchen (server/kitchen-copy.ts): the kitchen comes with the month and is kept beside it; the changes made
//   to it here are changes in the same numbered list (kind "kitchen"), so they go back in order with the answers.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config, DATA } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as kitchenCopy from "./kitchen-copy.ts";
import * as cuts from "./kitchen-cuts.ts";
import * as pics from "./kitchen-pics.ts";
import { KitchenError } from "../src/lib/kitchen.ts";
import {
  addDays, dayLabel, dayOf, daysOf, FAMILY_STALE_MINUTES, MAX, noteName, NOTES_PER_HOUR, NOTES_WAITING, noteText, over, PASS_REASONS, RATINGS, YMD,
  type ChangeResult, type CopyInfo, type FamilyChange, type FamilyFeed, type FamilyNote, type Idea, type Link, type Month, type Wish,
} from "../src/lib/family.ts";

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL, params: string[]) => unknown;
type Kit = {
  on: (method: string, pattern: string, h: Handler) => void;
  json: (res: ServerResponse, code: number, body: unknown) => void;
  body: (req: IncomingMessage, max?: number) => Promise<any>;
  mine: (method: string, pattern: string, h: Handler) => void;
  envAgent: (req: IncomingMessage) => string | null;
};

const FEED_FILE = join(DATA, "family-feed.json");
const LOG_FILE = join(DATA, "family-copy.json");
const KEEP = 500; // changes the owner's OS hasn't taken yet, at most: a full list refuses the next one, never drops one
const PAGE = 200;
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const bad = (m: string, code = 400) => new ContentError(code, m);
const one = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const cap = (n: string) => n.charAt(0).toUpperCase() + n.slice(1);
export const AGENTS_ELSEWHERE = "Family on this OS is a copy of another OS's Family (family.replica). Agents read it, file ideas and record plans on that OS.";

function writeWhole(file: string, data: unknown) {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

// ── what the owner's OS last sent ───────────────────────
let feedCache: { mtime: number; feed: FamilyFeed | null } = { mtime: -1, feed: null };
function readFeed(): FamilyFeed | null {
  if (!existsSync(FEED_FILE)) return null;
  const mtime = statSync(FEED_FILE).mtimeMs;
  if (mtime !== feedCache.mtime) {
    try { feedCache = { mtime, feed: JSON.parse(readFileSync(FEED_FILE, "utf8")) as FamilyFeed }; } catch { feedCache = { mtime, feed: null }; }
  }
  return feedCache.feed;
}
const isStale = (f: FamilyFeed) => !(Date.now() - Date.parse(f.at) < FAMILY_STALE_MINUTES * 60_000);
const ownerOf = (f: FamilyFeed | null) => f?.owner || "the owner";

// ── the answers given here, numbered, until the owner's OS takes them ──
type Log = { seq: number; changes: FamilyChange[] };
/** The list. Not there yet: empty. There and unreadable, or parsing but not a list this OS keeps (a count below 0, a
 *  change numbered out of order or past the count, one that isn't a change): refused in plain words, and never written
 *  over (a fresh list would lose what's on its way and start counting from 1 again; a wrong count would number a new
 *  change so the owner's OS never takes it). */
function readLog(): Log {
  let text: string;
  try { text = readFileSync(LOG_FILE, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return { seq: 0, changes: [] }; throw unreadableLog(); }
  let l: any = null;
  try { l = JSON.parse(text); } catch { /* below */ }
  if (!l || typeof l !== "object" || !Number.isInteger(l.seq) || l.seq < 0 || !Array.isArray(l.changes)) throw unreadableLog();
  let last = 0;
  for (const c of l.changes) {
    if (!c || typeof c !== "object" || !Number.isInteger(c.seq) || c.seq <= last || c.seq > l.seq || typeof c.id !== "string" || typeof c.kind !== "string") throw unreadableLog();
    last = c.seq;
  }
  return { seq: l.seq, changes: l.changes };
}
const unreadableLog = () => bad("What was done on this OS for Family couldn't be opened, so nothing was changed. What was saved is kept as it was.", 503);
/** A change, kept until the owner's OS takes it. Only changes the owner's OS has taken (up to the cursor its last month
 *  carried) ever leave the list; when KEEP are still waiting, a new one is refused rather than one of them dropped. */
function append(c: Omit<FamilyChange, "seq" | "id" | "at">, id = randomBytes(6).toString("hex")): FamilyChange {
  const log = readLog(), taken = readFeed()?.cursor ?? 0;
  const waiting = log.changes.filter((x) => !(x.seq <= taken));
  if (waiting.length >= KEEP) throw bad(`${KEEP} changes are already waiting to go to ${ownerOf(readFeed())}'s OS. Wait until it catches up, then make this one again.`, 429);
  const change = { ...c, seq: log.seq + 1, id, at: new Date().toISOString() } as FamilyChange;
  // what's been taken is kept while there's room (a delivered mark there still counts here), the oldest going first
  const done = log.changes.filter((x) => x.seq <= taken);
  writeWhole(LOG_FILE, { seq: change.seq, changes: [...done.slice(Math.max(0, done.length - (KEEP - waiting.length - 1))), ...waiting, change] });
  return change;
}
/** For Kitchen here (server/kitchen-copy.ts): keep one of its changes in this list, with the id it was checked under. */
export const appendChange = (c: Omit<FamilyChange, "seq" | "id" | "at">, id: string) => append(c, id);
/** For Kitchen here: keep several changes at once, in order, in ONE write of the list (a batch from Pick several or its
 *  Undo, round three): all of them or none, the list's own limit checked for all of them first. */
export function appendChanges(cs: { c: Omit<FamilyChange, "seq" | "id" | "at">; id: string }[]): void {
  if (!cs.length) return;
  const log = readLog(), taken = readFeed()?.cursor ?? 0;
  const waiting = log.changes.filter((x) => !(x.seq <= taken));
  if (waiting.length + cs.length > KEEP) throw bad(`${KEEP} changes are already waiting to go to ${ownerOf(readFeed())}'s OS. Wait until it catches up, then make this one again.`, 429);
  const at = new Date().toISOString();
  const added = cs.map(({ c, id }, i) => ({ ...c, seq: log.seq + 1 + i, id, at }) as FamilyChange);
  const done = log.changes.filter((x) => x.seq <= taken);
  writeWhole(LOG_FILE, { seq: log.seq + cs.length, changes: [...done.slice(Math.max(0, done.length - (KEEP - waiting.length - cs.length))), ...waiting, ...added] });
}
/** The changes of one kind still in the list, oldest first. */
export const changesOf = (kind: FamilyChange["kind"]) => readLog().changes.filter((c) => c.kind === kind);
/** For Kitchen here (server/kitchen-copy.ts carry): changes still on their way, rewritten in round two's shape, each
 *  keeping its number, id and time. Written whole. */
export function reviseChanges(next: Map<string, FamilyChange>) {
  const log = readLog();
  writeWhole(LOG_FILE, { seq: log.seq, changes: log.changes.map((c) => { const n = next.get(c.id); return n && n.seq === c.seq ? n : c; }) });
}
/** How the owner's OS took this copy's last changes (with the last month it sent). */
export const resultsHere = (): ChangeResult[] => readFeed()?.results ?? [];
/** Answered here and not taken by the owner's OS yet. Kitchen's changes are Kitchen's (server/kitchen-copy.ts). */
const pendingOf = (f: FamilyFeed | null, log = readLog()) => log.changes.filter((c) => c.seq > (f?.cursor ?? 0) && c.kind !== "kitchen");

/** Where this copy stands, for the screen. A refusal shows until something newer is said about the same idea or line. */
function info(f: FamilyFeed | null): CopyInfo {
  const log = readLog();
  const ours = new Map(log.changes.map((c) => [c.id, c]));
  // what a change is about: its idea or want-to-do line; a note (and its delivered mark) only itself
  const about = (c: { id: string; idea?: string; wish?: string; noteId?: string }) => c.idea ?? c.wish ?? c.noteId ?? c.id;
  const newest = new Map<string, number>();
  for (const c of log.changes) newest.set(about(c), Math.max(newest.get(about(c)) ?? 0, c.seq));
  const refused = (f?.results ?? []).filter((r) => !r.ok && r.kind !== "kitchen" && ours.has(r.id) && Date.now() - Date.parse(r.at) < 86_400_000
    && (r.kind === "wish" || newest.get(about(r)) === r.seq));
  return {
    person: f?.person ?? "", owner: f?.owner ?? "", at: f?.at ?? null, from: f?.from ?? null, to: f?.to ?? null,
    stale: !f || isStale(f), pending: pendingOf(f, log).map(({ seq, ...c }) => c), refused, kitchen: kitchenCopy.here(),
  };
}

// ── the month, as her screen asks for it ────────────────
export function month(from: string, to: string): Month {
  if (!YMD.test(from) || !YMD.test(to) || to <= from || to > addDays(from, 62)) throw bad("from and to must be days (YYYY-MM-DD), up to 62 days apart.");
  const f = readFeed();
  if (!f) return { tz: config.jot.timezone, bufferMinutes: 60, agent: { profile: "", name: "The family agent" }, events: [], ideas: [], comingUp: [], wishes: [], errors: [], copy: info(null) };
  const m = f.month, tz = m.tz, now = Date.now(), today = dayOf(now, tz);
  const errors = [...m.errors];
  if (from < f.from || to > f.to) errors.push(`Only ${dayLabel(f.from)} to ${dayLabel(addDays(f.to, -1))} came over from ${ownerOf(f)}'s OS.`);
  return {
    tz, bufferMinutes: m.bufferMinutes, agent: m.agent,
    events: m.events.filter((e) => daysOf(e, tz).some((d) => d >= from && d < to)),
    ideas: m.ideas.filter((i) => { const d = dayOf(i.start, tz); return (d >= from && d < to) || (i.status !== "passed" && Date.parse(i.end) >= now); }),
    comingUp: m.comingUp.filter((c) => (c.to >= from && c.from < to) || c.to >= today),
    wishes: m.wishes.filter((w) => !w.dropped && (!w.by || w.by >= today)),
    errors, copy: info(f), notes: notesOf(f), notesOn: m.notesOn === true,
  };
}
/** The notes that came with the month, each marked delivered here as soon as this person's relay said it texted it. */
function notesOf(f: FamilyFeed, log = readLog()): FamilyNote[] {
  const here = new Map(log.changes.filter((c) => c.kind === "delivered" && c.noteId).map((c) => [c.noteId!, c.at]));
  return (f.month.notes ?? []).map((n) => (n.delivered || !here.has(n.id) ? n : { ...n, delivered: here.get(n.id)! }));
}

// ── answering here: checked against what was sent, kept until the owner's OS takes it ──
function sent(): FamilyFeed {
  const f = readFeed();
  if (!f) throw bad("The Family month hasn't come over yet. It comes from the owner's OS every minute once it's set up; check back in a few minutes.", 409);
  return f;
}
const ideaIn = (f: FamilyFeed, id: string): Idea => {
  const i = /^[a-f0-9]{10}$/.test(id) ? f.month.ideas.find((x) => x.id === id) : undefined;
  if (!i) throw bad("No such idea.", 404);
  return i;
};
const wishIn = (f: FamilyFeed, id: string): Wish => {
  const w = /^[a-f0-9]{10}$/.test(id) ? f.month.wishes.find((x) => x.id === id) : undefined;
  if (!w) throw bad("That isn't on the list.", 404);
  return w;
};
/** Who answered, as this copy's person reads it: "You", the owner, or someone else by name. */
const whoSaid = (f: FamilyFeed, a: { by: string; role: string } | null | undefined) =>
  !a || a.role === "owner" ? ownerOf(f) : a.role === "family" && a.by === f.person ? "You" : cap(a.by);
const waiting = (f: FamilyFeed, idea: string) => pendingOf(f).some((c) => c.idea === idea && c.kind !== "feedback");

export function accept(id: string) {
  const f = sent(), i = ideaIn(f, id);
  if (isStale(f)) throw bad(`This copy is catching up with ${ownerOf(f)}'s OS. Accept waits until it does; check back in a few minutes.`, 409);
  if (waiting(f, id)) throw bad(`Already sent. ${ownerOf(f)}'s OS takes it in a moment.`, 409);
  if (i.status !== "idea") throw bad(i.status === "passed" ? `${whoSaid(f, i.answer)} passed on that one. Bring it back first.` : "Already accepted.", 409);
  if (Date.parse(i.start) < Date.now()) throw bad("That time has passed.", 409);
  if (i.blocked?.length) throw bad("That time isn't free any more.", 409);
  return { pending: true, change: append({ kind: "accept", idea: id }) };
}

export function pass(id: string, b: any) {
  const f = sent(), i = ideaIn(f, id), back = b?.back === true;
  if (waiting(f, id)) throw bad(`Already sent. ${ownerOf(f)}'s OS takes it in a moment.`, 409);
  if (back ? i.status !== "passed" : i.status !== "idea") throw bad(back ? "That one isn't passed." : "Only an open idea can be passed on.", 409);
  // only what this person passed on themselves comes back from here: the owner's no stays the owner's
  if (back && whoSaid(f, i.answer) !== "You") throw bad(`${whoSaid(f, i.answer)} passed on that one. Ask ${ownerOf(f)} to bring it back.`, 403);
  if (back) return { pending: true, change: append({ kind: "back", idea: id }) };
  const why = b?.reason === undefined || b?.reason === null || b?.reason === "" ? null : String(b.reason);
  if (why && !Object.hasOwn(PASS_REASONS, why)) throw bad(`reason is one of ${Object.keys(PASS_REASONS).join(", ")}, or none.`);
  return { pending: true, change: append({ kind: "pass", idea: id, ...(why ? { reason: why as FamilyChange["reason"] } : {}) }) };
}

export function feedback(id: string, b: any) {
  const f = sent(), i = ideaIn(f, id);
  if (i.status === "idea" || i.status === "passed") throw bad("That one was never accepted, so there's no outing to say how it was.", 409);
  if (!over(i)) throw bad("It isn't over yet.", 409);
  const rating = String(b?.rating ?? "");
  if (!Object.hasOwn(RATINGS, rating)) throw bad(`rating is one of ${Object.keys(RATINGS).join(", ")}.`);
  return { pending: true, change: append({ kind: "feedback", idea: id, rating: rating as FamilyChange["rating"], note: one(b?.note, MAX.line) }) };
}

export function addWish(b: any) {
  const f = sent(), tz = f.month.tz, today = dayOf(Date.now(), tz);
  const title = one(b?.title, MAX.title);
  if (!title) throw bad("Say what you want to do.");
  const by = b?.by ? String(b.by) : null;
  if (by && !YMD.test(by)) throw bad("by is the last day it can happen (YYYY-MM-DD).");
  if (by && by < today) throw bad("That day has passed.");
  if (by && by > addDays(today, 120)) throw bad("Keep it within the next four months.");
  const titles = [...f.month.wishes.filter((w) => !w.dropped).map((w) => w.title), ...pendingOf(f).flatMap((c) => (c.add ? [c.add.title] : []))];
  if (titles.some((t) => t.toLowerCase() === title.toLowerCase())) throw bad("That's already on the list.", 409);
  if (titles.length >= 30) throw bad("There are already 30 things on the list. Take some off first.", 429);
  const home = b?.home === true;
  return { pending: true, change: append({ kind: "wish", add: {
    title, home, where: home ? "Home" : one(b?.where, MAX.short), by, kind: b?.kind === "family" || b?.kind === "date" ? b.kind : null, note: one(b?.note, MAX.note),
  } }) };
}

export function dropWish(id: string) {
  const f = sent(), w = wishIn(f, id);
  if (w.dropped) throw bad("That's already off the list.", 409);
  if (!(w.added.role === "family" && w.added.by === f.person)) throw bad(`${whoSaid(f, w.added)} added that one. Ask ${ownerOf(f)} to take it off.`, 403);
  if (pendingOf(f).some((c) => c.kind === "drop" && c.wish === id)) throw bad(`Already sent. ${ownerOf(f)}'s OS takes it off in a moment.`, 409);
  return { pending: true, change: append({ kind: "drop", wish: id }) };
}

// ── notes: this OS's own agent, and this person's relay ──
/** The notes relay's own key (env BWOS_NOTES_RELAY_KEY), never an agent key: it opens /os/api/family-notes/* only (on
 *  the owner's OS and on a copy; server/index.ts). No agent is offered these routes: the relay is a script. */
export function relayTrusted(req: IncomingMessage): boolean {
  const key = config.family.relayKey;
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/);
  if (!key || !m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** Which of this OS's own agent keys (the env file's, never a connected computer's) the request carries, or null. */
export function envAgent(req: IncomingMessage): string | null {
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/);
  if (!m) return null;
  const a = Buffer.from(m[1]);
  for (const [key, agent] of config.agentKeys) { const b = Buffer.from(key); if (a.length === b.length && timingSafeEqual(a, b)) return agent; }
  return null;
}
/** The owner's OS has notes on (its last month says so). */
export const notesOnThere = () => readFeed()?.month.notesOn === true;
const notesReady = () => {
  const f = sent();
  if (f.month.notesOn !== true) throw bad(`Notes aren't switched on in ${ownerOf(f)}'s OS.`, 409);
  return f;
};
/** This OS's agent leaves a note for the owner, only when this person asked. A retry of the same words within ten
 *  minutes is the same note. */
export function leaveNote(b: any, agent: string | null) {
  // only this OS's note agent (config family.noteAgent here too: Alix), by its own env key
  if (!config.family.noteAgent) throw bad("Notes aren't switched on in this OS (config family.noteAgent).", 409);
  if (agent !== config.family.noteAgent) throw bad("Only this OS's own note agent leaves notes.", 403);
  const f = notesReady(), owner = noteName(ownerOf(f));
  if (String(b?.for ?? "").trim().toLowerCase() !== owner) throw bad(`for is who the note is for: ${owner}.`);
  const t = noteText(b?.text);
  if ("error" in t) throw bad(t.error);
  const log = readLog(), mine = log.changes.filter((c) => c.kind === "note");
  // a retry of a note the owner's OS refused is a new note, not the refused one again
  const refused = new Set((f.results ?? []).filter((r) => !r.ok).map((r) => r.id));
  const dup = mine.find((c) => c.text === t.text && !refused.has(c.id) && Date.now() - Date.parse(c.at) < 10 * 60_000);
  if (dup) return { pending: true, duplicate: true, change: dup };
  if (mine.filter((c) => Date.now() - Date.parse(c.at) < 3_600_000).length >= NOTES_PER_HOUR) throw bad(`That's ${NOTES_PER_HOUR} notes in the last hour. Wait a while before leaving another.`, 429);
  if (pendingOf(f, log).filter((c) => c.kind === "note").length >= NOTES_WAITING) throw bad(`${NOTES_WAITING} notes are already on their way to ${ownerOf(f)}'s OS.`, 429);
  return { pending: true, change: append({ kind: "note", text: t.text, agent }) };
}
/** For this person's relay: the notes for them not texted yet, oldest first. Only theirs. */
export function notesFor() {
  const f = notesReady();
  return { for: f.person, notes: notesOf(f).filter((n) => n.for === f.person && !n.delivered).sort((a, b) => a.at.localeCompare(b.at)) };
}
/** The relay texted it: marked here at once (so it isn't listed again) and sent back with the next pull. */
export function markDelivered(id: string) {
  const f = notesReady();
  const n = /^[a-f0-9]{10}$/.test(id) ? notesOf(f).find((x) => x.id === id) : undefined;
  if (!n) throw bad("No such note.", 404);
  if (n.for !== f.person) throw bad("That note isn't for the one whose relay this is.", 403);
  if (n.delivered) return { ...n, already: true };
  const c = append({ kind: "delivered", noteId: id });
  return { ...n, delivered: c.at };
}

// ── the owner's OS: its key, what it pulls, what it sends ──
/** The owner's OS's own key (env BWOS_FAMILY_SYNC_KEY), and only on a copy: it opens the two sync routes, nothing else. */
export function syncTrusted(req: IncomingMessage): boolean {
  const key = config.family.syncKey;
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/);
  if (!config.family.replica || !key || !m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}
/** The changes after `since`, oldest first, a page at a time (`limit`: fewer, if the owner's OS asks for fewer). */
export function changesSince(since: number, limit = PAGE) {
  // (Kitchen's round-one changes carried over first: the owner's OS never takes one in the old shape from here)
  kitchenCopy.carry();
  const log = readLog(), from = Math.max(0, Math.floor(since) || 0), n = Math.max(1, Math.min(PAGE, Math.floor(limit) || PAGE));
  return { latest: log.seq, items: log.changes.filter((c) => c.seq > from).slice(0, n) };
}

// A link from the feed only ever opens a web page: http(s), nothing that could run on this OS's own pages.
const url = (u: unknown) => (typeof u === "string" && /^https?:\/\/[^\s<>"]{3,}$/.test(u) && u.length <= MAX.url ? u : null);
const linksOf = (v: unknown): Link[] => (Array.isArray(v) ? v : []).slice(0, 20).flatMap((l: any) => { const u = url(l?.url); return u ? [{ label: one(l?.label, MAX.label) || "Link", url: u }] : []; });
/** Keep what the owner's OS sent, after checking its shape; written whole, never half. Never anything but the month. */
export function saveFeed(f: any): { ok: true; events: number; ideas: number; kitchen?: boolean; pics?: string } {
  if (f?.v !== 1 || !NAME.test(String(f.person)) || typeof f.owner !== "string" || !Number.isFinite(Date.parse(f.at)) || !YMD.test(String(f.from)) || !YMD.test(String(f.to)))
    throw bad("That isn't a Family month from the owner's OS.");
  const m = f.month;
  const arr = (v: unknown, n: number) => Array.isArray(v) && v.length <= n;
  if (!m || typeof m.tz !== "string" || !arr(m.events, 5000) || !arr(m.ideas, 2000) || !arr(m.comingUp, 500) || !arr(m.wishes, 500) || !arr(m.errors, 20) || !arr(f.results, 1000) || !Number.isInteger(f.cursor))
    throw bad("That month is the wrong shape.");
  const feed: FamilyFeed = {
    v: 1, at: new Date(Date.parse(f.at)).toISOString(), person: f.person, owner: one(f.owner, 60), from: f.from, to: f.to, cursor: Math.max(0, f.cursor),
    month: {
      tz: m.tz, bufferMinutes: Number(m.bufferMinutes) || 0, agent: { profile: one(m.agent?.profile, 40), name: one(m.agent?.name, 40) || "The family agent" },
      events: m.events.map((e: any) => ({ ...e, link: url(e?.link) })),
      ideas: m.ideas.map((i: any) => ({
        ...i, links: linksOf(i?.links), hold: i?.hold ? { ...i.hold, link: url(i.hold.link) } : null,
        plan: i?.plan ? { ...i.plan, links: linksOf(i.plan.links), checkout: i.plan.checkout && url(i.plan.checkout.url) ? { label: one(i.plan.checkout.label, MAX.label) || "Pay", url: url(i.plan.checkout.url)! } : null } : null,
      })),
      comingUp: m.comingUp.map((c: any) => ({ ...c, links: linksOf(c?.links) })),
      wishes: m.wishes, errors: m.errors.map((e: unknown) => one(e, 400)),
      notesOn: m.notesOn === true, notes: (Array.isArray(m.notes) ? m.notes.slice(0, 1000) : []).flatMap((n: any): FamilyNote[] =>
        { const t = noteText(n?.text);
          return /^[a-f0-9]{10}$/.test(String(n?.id)) && NAME.test(String(n?.for)) && NAME.test(String(n?.from)) && !("error" in t) && Number.isFinite(Date.parse(n?.at))
            ? [{ id: n.id, for: n.for, from: n.from, agent: /^[a-z][a-z0-9_-]{0,30}$/.test(String(n.agent)) ? n.agent : "agent", text: t.text, at: String(n.at),
              delivered: typeof n.delivered === "string" && Number.isFinite(Date.parse(n.delivered)) ? n.delivered : null }]
            : []; }),
    },
    results: f.results.filter((r: any) => typeof r?.id === "string" && typeof r?.ok === "boolean").map((r: any): ChangeResult => ({
      id: r.id, seq: Number(r.seq) || 0, kind: r.kind, ...(r.idea ? { idea: String(r.idea) } : {}), ...(r.wish ? { wish: String(r.wish) } : {}), ...(r.title ? { title: one(r.title, MAX.title) } : {}),
      ...(r.noteId ? { noteId: String(r.noteId).slice(0, 20) } : {}),
      ok: r.ok, why: r.why === null ? null : one(r.why, 400), at: String(r.at),
    })),
  };
  writeWhole(FEED_FILE, feed);
  feedCache = { mtime: -1, feed: null };
  // Family → Kitchen, when it came too: a kitchen that isn't right is left out, never the month, and the owner's OS is
  // told (`kitchen: false`), so it doesn't show this copy as in step
  let kitchen: boolean | undefined;
  if (f.kitchen !== undefined) {
    try { kitchenCopy.saveFeed(f.kitchen, { at: feed.at, person: feed.person, owner: feed.owner, cursor: feed.cursor }); kitchen = true; }
    catch (e) { kitchen = false; console.error(`family copy: the kitchen that came with the month wasn't kept (${e instanceof KitchenError ? "it isn't a kitchen from the owner's OS" : "it couldn't be written here"})`); }
  }
  // (round four: this copy keeps product pictures, and which it has, so the owner's OS sends them only when they differ)
  return { ok: true, events: feed.month.events.length, ideas: feed.month.ideas.length, ...(kitchen === undefined ? {} : { kitchen }), ...(kitchen ? { pics: pics.signature(), cuts: pics.signature(pics.list(cuts.CUTS)) } : {}) };
}

// ── routes ─────────────────────────────────────────────
export function register({ on, json, body, mine, envAgent: agentHere }: Kit) {
  mine("GET", "/os/api/family/month", (_q, res, u) => json(res, 200, month(u.searchParams.get("from") ?? "", u.searchParams.get("to") ?? "")));
  mine("POST", "/os/api/family/ideas/:id/accept", (_q, res, _u, [id]) => json(res, 200, accept(id)));
  mine("POST", "/os/api/family/ideas/:id/pass", async (req, res, _u, [id]) => json(res, 200, pass(id, await body(req))));
  mine("POST", "/os/api/family/ideas/:id/feedback", async (req, res, _u, [id]) => json(res, 200, feedback(id, await body(req))));
  mine("POST", "/os/api/family/wishes", async (req, res) => json(res, 200, addWish(await body(req))));
  mine("POST", "/os/api/family/wishes/:id/drop", (_q, res, _u, [id]) => json(res, 200, dropWish(id)));
  // the owner's own controls stay on the owner's OS
  const theirs = (_q: IncomingMessage, res: ServerResponse) => {
    const o = ownerOf(readFeed());
    json(res, 409, { error: `This is a copy of ${o}'s Family month. Only ${o} can do that, on ${o === "the owner" ? "their" : `${o}'s`} own OS.` });
  };
  for (const [m, p] of [["POST", "/os/api/family/events"], ["PATCH", "/os/api/family/events/:id"], ["POST", "/os/api/family/ideas/:id/ask"], ["POST", "/os/api/family/ideas/:id/move"],
    ["POST", "/os/api/family/ideas/:id/cancel"], ["POST", "/os/api/family/wishes/:id/ask"]] as const) mine(m, p, theirs);
  // notes: this OS's own note agent leaves one (its env key); this person's relay reads and marks (its own key)
  on("POST", "/os/api/agent/family/notes", async (req, res) => json(res, 200, leaveNote(await body(req), agentHere(req))));
  const relay = (req: IncomingMessage) => { if (!relayTrusted(req)) throw bad("Only the notes relay reads and marks notes.", 403); };
  on("GET", "/os/api/family-notes/waiting", (req, res) => { relay(req); json(res, 200, notesFor()); });
  on("POST", "/os/api/family-notes/:id/delivered", (req, res, _u, [id]) => { relay(req); json(res, 200, markDelivered(id)); });
  // the owner's OS, with its key (server/index.ts lets it in through syncTrusted)
  const fromOwner = (req: IncomingMessage) => { if (!syncTrusted(req)) throw bad("Only the owner's OS keeps this copy in step.", 403); };
  on("GET", "/os/api/family-sync/changes", (req, res, u) => { fromOwner(req); json(res, 200, changesSince(Number(u.searchParams.get("since")) || 0, Number(u.searchParams.get("limit")) || PAGE)); });
  on("POST", "/os/api/family-sync/feed", async (req, res) => { fromOwner(req); json(res, 200, saveFeed(await body(req, 16_000_000))); });
  // round four: Kitchen's product pictures, from the owner's OS only (it never asks the outside from here): which this
  // copy has, and the ones to add with the whole list it keeps (server/kitchen-pics.ts receive checks every one)
  // ("cuts": the same pictures cut out, their own list, kept the same way)
  for (const [path, box] of [["pics", undefined], ["cuts", cuts.CUTS]] as const) {
    on("GET", `/os/api/family-sync/${path}`, (req, res) => { fromOwner(req); json(res, 200, { have: pics.list(box) }); });
    on("POST", `/os/api/family-sync/${path}`, async (req, res) => {
      fromOwner(req);
      if (!kitchenCopy.sharing()) throw bad("No kitchen has come over yet.", 409);
      // (bound to the kitchen it was accepted for: written only while that one is still shared, Astra A-M6; a body no
      // bigger than a pass of pictures can be, Astra M5)
      const epoch = kitchenCopy.kitchenEpoch();
      try { json(res, 200, await pics.receive(await body(req, 3_000_000), () => kitchenCopy.kitchenEpoch() === epoch && kitchenCopy.sharing(), box)); }
      catch (e) { const c = (e as { code?: unknown }).code; if (c === 400 || c === 409) throw bad((e as Error).message, c); throw e; }
    });
  }
}
