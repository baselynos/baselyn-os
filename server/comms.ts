// Comms — talk to the Hermes agents without Discord, through the gateway's own API server
// (same agents, same memory). Keys stay server-side: HERMES_KEY_<PROFILE> in the service env.
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HIDDEN_SOURCES } from "./hermes-chains.ts";
import { rowsOf } from "./hermes-mirror.ts";
import { reread, tableOf } from "./hermes-sessions.ts";
import { DatabaseSync } from "node:sqlite";
import { config, hermesKey, HERMES_HOME } from "./config.ts";
import * as features from "./features.ts";
import { lookingAt, notify } from "./notify.ts";
import * as activity from "./chat-activity.ts";
import * as chatApprovals from "./chat-approvals.ts";
import { BRIEF_END as BLOCK_BRIEF_END, blockTitle, briefHead, storedWords, stripBlocksIn } from "./chat-blocks.ts";
import { knownNotes } from "./chat-note.ts";
import { apiForwardRow, firstForwardTitle, forwardReader, keepRename, recordForward, readable } from "./forward-history.ts";
import { canonicalForward } from "../src/lib/forward-proof.ts";
import type { ForwardData } from "../src/lib/outside-material.ts";
import { sentTo } from "./sent-blocks.ts";
import { stepPictures, unwrapBridge, type StepPictures } from "../src/lib/step-pictures.ts";

export const base = (profile: string) => `${config.hermes.api}${profile === "default" ? "" : `/p/${encodeURIComponent(profile)}`}`;

export function guard(profile: string) {
  if (!config.hermes.api) throw new Error("Hermes API is not configured on this host");
  if (!config.hermes.profiles.some((p) => p.id === profile)) throw new Error("unknown profile");
  const key = hermesKey(profile);
  if (!key) throw new Error(`no API key for ${profile}`);
  return key;
}

export async function call(profile: string, path: string, init: RequestInit = {}) {
  const key = guard(profile);
  const r = await fetch(base(profile) + path, {
    ...init,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...(init.headers ?? {}) },
    signal: init.signal ?? AbortSignal.timeout(15000),
  });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!r.ok) throw Object.assign(new Error(data?.error?.message ?? data?.error ?? `Hermes ${r.status}`), { status: r.status });
  return data;
}

/** Why an agent can't be reached, in the OS's own words: Hermes' could carry an address or a key. */
function whyNot(e: any): string {
  if (e?.status === 401 || e?.status === 403) return "Hermes turned down the key this OS has for it. Its key needs to be saved again.";
  if (e?.status === 404) return "Hermes answered, but not as this OS expects. It may need an update.";
  if (e?.status === 429) return "Hermes is busy. Try again in a moment.";
  if (e?.name === "TimeoutError" || e?.name === "AbortError" || e?.status === 408 || e?.status === 504) return "Hermes took too long to answer. Try again in a moment.";
  return e?.status ? "Hermes had a problem answering. Try again in a moment." : "Hermes isn't answering. It may be off or starting up.";
}
const logged = new Map<string, string>(); // each agent's state as last written to the log: a change is a line, a poll isn't
function note(profile: string, state: string) {
  if ((logged.get(profile) ?? "ok") !== state) console.info(`bwos: ${profile}'s chat connection: ${state}`);
  logged.set(profile, state);
}
/** The agents to talk to, and whether each answers right now. */
export async function profiles() {
  const reach = async (p: (typeof config.hermes.profiles)[number]): Promise<typeof p & { ok: boolean; error?: string }> => {
    if (!hermesKey(p.id)) { note(p.id, "no key"); return { ...p, ok: false, error: "This OS has no key for it yet." }; }
    try { await call(p.id, "/v1/capabilities"); note(p.id, "ok"); return { ...p, ok: true }; } catch (e: any) {
      note(p.id, e?.status ? `HTTP ${e.status}` : String(e?.cause?.code ?? e?.name ?? "no answer"));
      return { ...p, ok: false, error: whyNot(e) };
    }
  };
  return config.hermes.api ? { enabled: true, profiles: await Promise.all(config.hermes.profiles.map(reach)) } : { enabled: false, profiles: [] };
}

const unwrap = (d: any) => (Array.isArray(d) ? d : d?.sessions ?? d?.data ?? d?.items ?? []);

// conversations a person had — not the agent's own cron/subagent/system runs (Crew search indexes the same set)
export { HIDDEN_SOURCES };

// Hermes lists sessions by last activity, 200 at most a call, and can't leave a source out. An agent with many scheduled
// runs (Mira: ~225 a day) fills the newest rows with them, and the owner's chats fall off the end: on 2026-12-05 her 160
// newest rows reached back 17 hours and held one chat. So when the newest
// page doesn't hold the chats asked for, the list reads on (`offset`). That costs a call per page (Mira: ~0.2 s each,
// eight pages for 40 chats), so the older chats are remembered per agent: a chat can only change by becoming active,
// which puts it back on the newest page, read fresh every time.
const PAGE = 200, MAX_PAGES = 12, WALK_FOR = 100; // how far a reading goes: 2,400 sessions back, or until it holds 100 chats
const OLDER_FOR = 15 * 60_000, OLDER_RETRY = 60_000; // how long the older chats are trusted; sooner after a reading that failed
const FIRST_WAIT = 2500; // how long a list waits for the first reading of the older chats; the rest arrives with the next look
type Chat = { id: string; title: string | null; source: string | null; startedAt: number | null; lastActivity: number | null; messages: number | null; ended: boolean };
type Older = { top: Chat[]; deep: Chat[]; at: number; read: boolean; reading: Promise<void> | null };
const older = new Map<string, Older>();

const chatOf = (profile: string, s: any): Chat => ({
  // (a title Hermes made from the OS's chat note or project brief is no title: server/chat-blocks.ts)
  id: s.id, title: firstForwardTitle(profile, s.id, stateDb(profile)) || [s.title, s.display_name].find((t) => t && !blockTitle(t)) || null, source: s.source ?? null,
  startedAt: s.started_at ?? null, lastActivity: s.last_activity_at ?? s.started_at ?? null,
  messages: s.message_count ?? null, ended: !!s.ended_at,
});
const isChat = (s: any) => !HIDDEN_SOURCES.has(s.source);
const more = (d: any, rows: any[]) => rows.length >= PAGE && d?.has_more !== false;

/** Reads the pages after the newest one into `o.deep`. A first reading fills it as it goes, so a list that stopped
 *  waiting still has what was read by then; a later one replaces it only once it ended well. */
async function readOlder(profile: string, o: Older, seen: Set<string>, have: number) {
  const found: Chat[] = o.read ? [] : (o.deep = []);
  let ok = true;
  try {
    for (let page = 1; page < MAX_PAGES && have + found.length < WALK_FOR; page++) {
      const d = await call(profile, `/api/sessions?limit=${PAGE}&offset=${page * PAGE}`);
      const rows = unwrap(d).filter((s: any) => !seen.has(s.id));
      if (!rows.length) break; // nothing new: the end, or a Hermes that doesn't page
      for (const s of rows) { seen.add(s.id); if (isChat(s)) found.push(chatOf(profile, s)); }
      if (!more(d, unwrap(d))) break;
    }
  } catch { ok = false; } // Hermes busy part-way: keep what there is and read again soon
  if (ok) o.deep = found;
  else if (o.read) { const had = new Set(o.deep.map((c) => c.id)); o.deep = [...o.deep, ...found.filter((c) => !had.has(c.id))]; }
  o.read = true;
  o.at = ok ? Date.now() : Date.now() - OLDER_FOR + OLDER_RETRY;
}

export async function sessions(profile: string, limit = 40): Promise<any[]> { // (untyped rows, as its callers have always had)
  const d = await call(profile, `/api/sessions?limit=${PAGE}`), rows = unwrap(d);
  const top: Chat[] = rows.filter(isChat).map((s: any) => chatOf(profile, s));
  if (!more(d, rows)) { older.delete(profile); return top.slice(0, limit); } // the newest page is the whole list
  let o = older.get(profile);
  if (!o && top.length >= limit) return top.slice(0, limit);
  if (!o) older.set(profile, (o = { top: [], deep: [], at: 0, read: false, reading: null }));
  const now = new Set<string>(rows.map((s: any) => s.id));
  if (o.read) { // a chat that was on the newest page and isn't any more has only moved down: it stays, ahead of the older ones
    const deep = new Set(o.deep.map((c) => c.id));
    o.deep = [...o.top.filter((c) => !now.has(c.id) && !deep.has(c.id)), ...o.deep.filter((c) => !now.has(c.id))];
  }
  o.top = top;
  if (top.length >= limit) return top.slice(0, limit);
  if (!o.reading && Date.now() - o.at > OLDER_FOR) { const mine = o; o.reading = readOlder(profile, o, now, top.length).finally(() => { mine.reading = null; }); }
  if (o.reading && !o.read) { // the first look waits a moment for it; later ones show what's remembered while it reads
    let t: NodeJS.Timeout | undefined;
    await Promise.race([o.reading, new Promise<void>((r) => { t = setTimeout(r, FIRST_WAIT); })]);
    clearTimeout(t);
  }
  const ids = new Set(top.map((c) => c.id));
  return [...top, ...o.deep.filter((c) => !ids.has(c.id))].slice(0, limit);
}
/** A chat renamed here shows its new name at once, wherever in the list it is. */
function renamed(profile: string, id: string, title: string) {
  keepRename(profile, chatRoot(profile, id), title);
  const o = older.get(profile);
  for (const c of o ? [...o.top, ...o.deep] : []) if (c.id === id) c.title = title;
}

// Hermes titles must be unique per profile and it auto-titles after the first turn, so create untitled.
/** A new session for this agent. `signal` (a room's Stop) cancels the call, on top of its usual 15 s limit. */
export async function createSession(profile: string, signal?: AbortSignal) {
  const d = await call(profile, "/api/sessions", { method: "POST", body: "{}", ...(signal ? { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) } : {}) });
  return { id: d?.session?.id ?? d?.id ?? d?.session_id };
}

// A project chat's first turn opens with the project brief (server/projects.ts brief()), and a turn from the OS's chat
// can carry the chat note (server/chat-note.ts). They're the OS's, not the owner's, so history takes them off
// (server/chat-blocks.ts) and marks the message instead.
export const BRIEF_HEAD = briefHead(config.instance.product), BRIEF_END = BLOCK_BRIEF_END;

const clip = (v: string, n: number) => (v.length > n ? v.slice(0, n) + `\n… (${v.length - n} more characters)` : v);
const parseArgs = (a: any) => { if (typeof a !== "string") return a ?? null; try { return JSON.parse(a); } catch { return a; } };

// Each profile's Hermes database (Mira's sits at the top of the Hermes home). The OS only ever opens it read-only.
export const stateDb = (p: string) => (p === "default" ? join(HERMES_HOME, "state.db") : join(HERMES_HOME, "profiles", p, "state.db"));

// The profile-wide high-water mark covers a user turn written in a new compression child.
export function latestUserMid(profile: string) {
  const path = stateDb(profile);
  if (!existsSync(path)) return 0;
  const db = new DatabaseSync(path, { readOnly: true });
  try { return Number(db.prepare("select max(id) n from messages where role = 'user'").get()?.n ?? 0); }
  finally { db.close(); }
}

// What she said on the way, by message id. With Codex models Hermes keeps those words only in the row's
// codex_message_items (phase "commentary"), never in its content, and its API doesn't return that field, so history
// reads them from state.db. Nothing found (another model, an older database, no file) just means no notes.
// It's a read of the whole chat, so the readers' thread makes it (server/hermes-mirror.ts): nobody else waits for a long one.
export async function commentary(profile: string, list: any[]) {
  const out = new Map<number, string>();
  const file = stateDb(profile), ids = list.filter((m: any) => m.role === "assistant" && Number.isInteger(m.id)).map((m: any) => m.id as number);
  if (!ids.length || !existsSync(file)) return out;
  try {
    const rows = await rowsOf(file, `select id, codex_message_items as items from messages where id in (select value from json_each(?))
      and codex_message_items like '%commentary%'`, [JSON.stringify(ids)]);
    for (const r of rows) {
      let items: any;
      try { items = JSON.parse(r.items); } catch { continue; }
      const words = (Array.isArray(items) ? items : []).filter((i: any) => i?.type === "message" && i.phase === "commentary")
        .map((i: any) => (Array.isArray(i.content) ? i.content : []).map((c: any) => (typeof c?.text === "string" ? c.text : "")).join("").trim())
        .filter(Boolean).join("\n\n");
      if (words) out.set(r.id, words);
    }
  } catch {}
  return out;
}

// A reply still being written: its newest saved step is a tool call or a tool's result, not the answer. Past this long
// with nothing new it's a turn that died part-way (a restart mid-tool), not one still going.
const STILL_GOING_S = 20 * 60;

// History → turns. Tool calls (assistant.tool_calls + tool results) fold into the assistant turn, with args + output.
// The last turn carries `pending` while Hermes is still working on it, so Crew keeps following along.
// `briefAnywhere`: the chat is a project chat (server/projects.ts isProjectChat), whose brief can ride a later message
// (put into a project part-way); in any other chat a brief comes off only the first owner message (server/chat-blocks.ts).
// `sid`: which chat the list is (a "where we left off" block comes off only when it's exactly one the OS recorded sending
// to that chat, server/sent-blocks.ts; without it, none does).
// `resolved`: the chat Hermes answered with (asked by a compressed chat's id, its API answers with the continuation and
// says so in `session_id`): a step's pictures are asked for by it (server/step-pictures.ts walks back up its chain).
// `said`: what commentary() found for this list.
export type TurnOpts = { briefAnywhere?: boolean; sid?: string; resolved?: string; said?: Map<number, string> };
const CHAT_ID = /^[A-Za-z0-9_.-]{1,128}$/;
export async function messages(profile: string, id: string, opts: TurnOpts = {}) {
  const d = await call(profile, `/api/sessions/${encodeURIComponent(id)}/messages`);
  const list = unwrap(d).length ? unwrap(d) : d?.messages ?? [];
  const resolved = typeof d?.session_id === "string" && CHAT_ID.test(d.session_id) ? d.session_id : id;
  return messageTurns(profile, list, { sid: id, resolved, said: await commentary(profile, list), ...opts });
}

// Turns the OS's Crew chat is streaming now, per chat (server/index.ts, the stream route): a count, so the guard stays up
// until every send to that chat has ended, whichever ends first (two tabs, a queued message). A compressed chat and its
// continuations are one chat to Hermes (it carries a turn sent to either on in the live tip), so they share one key: the
// chain's root, read from state.db (read-only); no database, or anything odd in it, and the id is its own key.
const runs = new Map<string, { count: number; overlapped: boolean }>();
export function chatRoot(profile: string, sid: string) {
  return chatChain(profile, sid).at(-1)!;
}
/** The ids from this one up its compression chain to the chain's first id (the last one): one id when it was never
 *  compressed, or when there's no database to tell. */
export function chatChain(profile: string, sid: string): string[] {
  const chain = [sid];
  if (!config.hermes.profiles.some((p) => p.id === profile)) return chain;
  const file = stateDb(profile);
  if (!existsSync(file)) return chain;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const up = db.prepare("select p.id as id, p.end_reason as why from sessions c join sessions p on p.id = c.parent_session_id where c.id = ?");
    for (let i = 0; i < 64; i++) {
      const parent = up.get(chain.at(-1)!) as { id: string; why: string | null } | undefined;
      if (!parent || parent.why !== "compression" || chain.includes(parent.id)) break;
      chain.push(parent.id);
    }
    return chain;
  } catch { return [sid]; } finally { db?.close(); }
}
/** What Hermes' own database says of a chat: its chain's first id and where that chat came from. Null: the database
 *  was read and has no such session (a made-up id, or a chat since deleted). Undefined: there's no database to ask, or it
 *  couldn't be read just now (nobody can say either way). Unlike chatRoot, never the bare id on trust. */
export function chatKnown(profile: string, sid: string): { root: string; source: string | null } | null | undefined {
  if (!config.hermes.profiles.some((p) => p.id === profile)) return null;
  const file = stateDb(profile);
  if (!existsSync(file)) return undefined;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    // (never waited on: a busy database is "nobody can say", and whoever asked asks again)
    let at = db.prepare("select id, source from sessions where id = ?").get(sid) as { id: string; source: string | null } | undefined;
    if (!at) return null;
    const up = db.prepare("select p.id as id, p.source as source, p.end_reason as why from sessions c join sessions p on p.id = c.parent_session_id where c.id = ?");
    for (const seen = [at.id]; seen.length < 64;) {
      const parent = up.get(at.id) as { id: string; source: string | null; why: string | null } | undefined;
      if (!parent || parent.why !== "compression" || seen.includes(parent.id)) break;
      at = parent; seen.push(parent.id);
    }
    return { root: at.id, source: at.source ?? null };
  } catch { return undefined; } finally { db?.close(); }
}
/** A chat the owner can write in from the OS: one started here (the Crew view's own rule, src/views/comms.tsx `writable`).
 *  A chat that came in from Discord, a schedule or anywhere else is read here, never written. */
export const writableSource = (source: string | null | undefined) => !source || source === "api_server" || source === "api";
/** Whether words may be sent into a chat that already exists, on the word of Hermes' own database and nothing less.
 *  "yes": the database was read, has the chat, and the chat started in the OS. "elsewhere": it has it, and it came in
 *  from Discord, a schedule or anywhere else. "gone": it was read and has no such chat. "unknown": there's no database to
 *  ask, or it's locked or can't be read just now. Unknown is never yes: whoever sends into an existing chat waits until
 *  someone can say (server/channels.ts). */
export function chatWritable(profile: string, sid: string): "yes" | "elsewhere" | "gone" | "unknown" {
  const chat = chatKnown(profile, sid);
  return chat === undefined ? "unknown" : chat === null ? "gone" : writableSource(chat.source) ? "yes" : "elsewhere";
}
/** Every continuation this profile's database knows, mapped to its chain's first id (from the kept session table; ids that
 *  were never compressed aren't in it). */
export function chatRoots(profile: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!config.hermes.profiles.some((p) => p.id === profile)) return out;
  const file = stateDb(profile);
  if (!existsSync(file)) return out;
  const parent = new Map<string, string>(), rows = tableOf(file)?.rows;
  if (!rows) return out;
  for (const r of rows.values()) if (r.parent_session_id && rows.get(r.parent_session_id)?.end_reason === "compression") parent.set(r.id, r.parent_session_id);
  for (const id of parent.keys()) {
    let root = id;
    for (let i = 0; i < 64 && parent.has(root) && parent.get(root) !== id; i++) root = parent.get(root)!;
    if (root !== id) out.set(id, root);
  }
  return out;
}
const runKey = (profile: string, sid: string) => `${profile}/${chatRoot(profile, sid)}`;
/** The "where we left off" blocks the OS sent this chat (any id of its compression chain): server/sent-blocks.ts. */
const sentBlocks = (profile: string, sid: string) => sentTo(profile, chatRoot(profile, sid));
/** A send to this chat has started: call what it gives back (once; again is harmless) when that send has ended. */
export function runStarted(profile: string, sid: string) {
  const k = runKey(profile, sid);
  const active = runs.get(k) ?? { count: 0, overlapped: false };
  if (++active.count > 1) active.overlapped = true;
  runs.set(k, active);
  let open = true;
  const end = () => {
    if (!open) return;
    open = false;
    if (--active.count === 0) runs.delete(k);
  };
  return Object.assign(end, { uncontested: () => open && !active.overlapped });
}
/** Whether any send to this chat (or another part of its compression chain) is still going. */
export const running = (profile: string, sid: string) => runs.has(runKey(profile, sid));

// A CHOICE: tap (server/index.ts) answers one reply: it goes only while that reply is the chat's newest message, finished,
// and nothing is running in the chat. "" = fine to send; otherwise the sentence the owner sees, and nothing is sent.
export const BUSY_CHOICE = "That answer wasn't sent: the agent is still working in this chat. Pick again once the reply is done.";
const STALE_CHOICE = "That answer wasn't sent: the chat has moved on since that reply.";
export async function staleChoice(profile: string, id: string, reply: unknown, running: boolean, opts: TurnOpts = {}) {
  if (running) return BUSY_CHOICE;
  if ((typeof reply !== "string" && typeof reply !== "number") || !String(reply)) return STALE_CHOICE;
  const turns = await messages(profile, id, opts);
  const last = turns[turns.length - 1];
  if (last?.pending) return BUSY_CHOICE;
  if (!last || last.role !== "assistant" || last.mid === undefined || String(last.mid) !== String(reply)) return STALE_CHOICE;
  return "";
}

export function messageTurns(profile: string, list: any[], { briefAnywhere = false, sid, resolved, said = new Map() }: TurnOpts = {}) {
  const notes = knownNotes(), sent = sid ? sentBlocks(profile, sid) : undefined;
  const forwards = sid ? forwardReader(profile, chatRoot(profile, resolved ?? sid)) : undefined;
  let owners = 0; // owner messages so far: a brief comes off only the first, unless briefAnywhere
  const text = (c: any) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => x.text ?? "").join("") : String(c ?? ""));
  const out: any[] = [];
  const byCall = new Map<string, any>();
  // a step's pictures (src/lib/step-pictures.ts), read from the whole result before it's clipped for the page, and from
  // the call as Hermes saved it (its raw arguments, a bridged call's outer name): exactly what the picture route reads.
  // Only a call and its own result count (a result with no call of its own names nothing), and a call that didn't work
  // keeps only what it was given to look at.
  const pictured = (t: any, step: { name: string; args?: unknown; output?: unknown }) => {
    const p: StepPictures = stepPictures(step);
    if (p.files.length || p.links.length) { t.pics = p; if (resolved && resolved !== sid) t.chat = resolved; }
    else { delete t.pics; delete t.chat; }
  };
  // when each assistant turn's newest row was saved (its time, below); kept apart from the turn, so nothing new is sent
  const lastAt = new Map<any, number>();
  const answered = new Set<any>(); // tool calls whose result is saved: in a reply still being written the others are under way
  const seen = (turn: any, ts: unknown) => { if (stamp(ts) !== null) lastAt.set(turn, ts as number); };
  const host = (ts: any) => {
    let h = out[out.length - 1];
    if (!h || h.role !== "assistant") out.push(h = { role: "assistant", content: "", tools: [], order: [], ts });
    seen(h, ts);
    return h;
  };
  const remember = (turn: any, id: unknown) => {
    if (typeof id === "number" || typeof id === "string") (turn.mids ??= []).push(id);
  };
  for (const m of list) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const h = host(m.timestamp ?? null);
      remember(h, m.id);
      // what she said on the way (Discord shows it between the tool calls): kept in order with the tools, "n" / "t"
      const note = text(m.content).trim() ? text(m.content) : said.get(m.id);
      if (note) { (h.notes ??= []).push(note); (h.order ??= []).push("n"); }
      for (const tc of m.tool_calls) {
        // a call through Hermes' tool bridge ("tool_call" holding one call) is that call: its name and its arguments
        const t: any = { ...unwrapBridge({ name: tc.function?.name ?? "tool", args: parseArgs(tc.function?.arguments) }), state: "done", output: null as string | null };
        const asCalled = { name: tc.function?.name ?? "tool", args: tc.function?.arguments };
        pictured(t, asCalled);
        h.tools.push(t);
        (h.order ??= []).push("t");
        // a row that made one call: its result's time less the row's is how long that step took. A row that made several
        // (Hermes runs them side by side and saves the results together after the batch) gives no step its own time.
        const call = { tool: t, turn: h, at: m.tool_calls.length === 1 ? m.timestamp : null, asCalled };
        if (tc.id) byCall.set(tc.id, call);
        if (tc.call_id) byCall.set(tc.call_id, call);
      }
    } else if (m.role === "tool" || m.tool_name) {
      const t = (m.tool_call_id && byCall.get(m.tool_call_id)) || null;
      if (t) {
        t.tool.output = clip(text(m.content), 4000);
        const failed = didntWork(text(m.content));
        pictured(t.tool, failed ? t.asCalled : { ...t.asCalled, output: m.content });
        answered.add(t.tool);
        if (failed) t.tool.state = "failed";
        const took = span(t.at, m.timestamp);
        if (took !== null) t.tool.seconds = took;
        remember(t.turn, m.id); seen(t.turn, m.timestamp);
      }
      else {
        const h = host(m.timestamp ?? null); remember(h, m.id);
        const t: any = { name: m.tool_name ?? "tool", state: didntWork(text(m.content)) ? "failed" : "done", args: null, output: clip(text(m.content), 4000) };
        h.tools.push(t); (h.order ??= []).push("t"); // (no pictures: nothing in the chat says what this result was a call to)
      }
    } else if ((m.role === "user" || m.role === "assistant") && text(m.content).trim()) {
      // the answer's own row can open with what she said before it, as Discord shows it: a note ahead of the answer
      if (m.role === "assistant" && said.has(m.id)) { const h = host(m.timestamp ?? null); (h.notes ??= []).push(said.get(m.id)!); (h.order ??= []).push("n"); }
      const prev = out[out.length - 1];
      if (m.role === "assistant" && prev?.role === "assistant" && !prev.content) { prev.content = text(m.content); prev.mid = m.id; seen(prev, m.timestamp); }
      else if (m.role === "user") {
        // the OS's blocks come off (from the text part of a message sent with a picture, too)
        const wire = text(m.content);
        const forwarded = forwards?.(Array.isArray(m.content) ? storedWords("\0json:" + JSON.stringify(m.content)) : storedWords(wire), m.id);
        const own = stripBlocksIn(wire, { notes, brief: briefAnywhere || owners++ === 0, sent });
        out.push({ role: m.role, content: own.text, ...(forwarded && { forwarded }), tools: [], ts: m.timestamp ?? null, mid: m.id, ...(own.brief ? { brief: true } : {}), ...(own.left ? { left: true } : {}), ...(own.note ? { note: true } : {}), ...(own.secret ? { secret: own.secret } : {}) });
      } else out.push({ role: m.role, content: text(m.content), tools: [], ts: m.timestamp ?? null, mid: m.id });
      remember(out.at(-1), m.id);
      if (m.role === "user") Object.defineProperty(out.at(-1), "wireText", { value: text(m.content) });
    }
  }
  const tip = [...list].reverse().find((m: any) => m.role === "user" || m.role === "assistant" || m.role === "tool");
  const working = !!tip && (tip.role === "tool" || (tip.role === "assistant" && Array.isArray(tip.tool_calls) && tip.tool_calls.length > 0));
  const last = out[out.length - 1];
  if (working && last?.role === "assistant" && typeof tip.timestamp === "number" && Date.now() / 1000 - tip.timestamp < STILL_GOING_S) {
    last.pending = true;
    // its calls with no result saved yet are the steps under way (src/views/chat-steps.tsx draws them as running)
    for (const t of last.tools) if (!answered.has(t) && t.output === null) t.state = "running";
  }
  // How long each finished reply took: from the owner's message before it to the reply's newest saved row (Crew's
  // "Worked for 21 s · 2 steps", src/lib/chat-steps.ts). Left off when either time isn't a real one or the answer isn't
  // sane (src/views/chat-steps.tsx then says only how many steps).
  out.forEach((turn, i) => {
    if (turn.role !== "assistant" || turn.pending || out[i - 1]?.role !== "user") return;
    const took = span(out[i - 1].ts, lastAt.get(turn) ?? turn.ts);
    if (took !== null) turn.seconds = took;
  });
  return out;
}
// a Hermes row's time (epoch seconds), or null
const stamp = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
/** Seconds between two row times, to the hundredth, only when both are real and the answer is sane (0 to under a day). */
function span(from: unknown, to: unknown): number | null {
  const a = stamp(from), b = stamp(to);
  if (a === null || b === null) return null;
  const s = b - a;
  return s >= 0 && s < 86_400 ? Math.round(s * 100) / 100 : null;
}
/** A tool's saved result that says the tool itself didn't work: Hermes' JSON with `success` or `ok` false, or an error
 *  and no output. A command's non-zero exit code alone isn't that (a search that finds nothing exits 1): it stays in the
 *  step's detail ("Exit code 1"). Anything else (plain text, JSON that doesn't parse) is a step that worked. */
export function didntWork(content: unknown): boolean {
  if (typeof content !== "string" || !content.trimStart().startsWith("{") || content.length > 200_000) return false;
  let r: any;
  try { r = JSON.parse(content); } catch { return false; }
  if (!r || typeof r !== "object" || Array.isArray(r)) return false;
  if (r.success === false || r.ok === false) return true;
  return typeof r.error === "string" && r.error.trim() !== "" && !(typeof r.output === "string" && r.output.trim());
}

export const steer = (profile: string, runId: string, input: string) =>
  call(profile, `/v1/runs/${encodeURIComponent(runId)}/steer`, { method: "POST", body: JSON.stringify({ input }) });

// An agent stopped to ask in a chat the OS carries. The answer goes to that run and that one question of it; the place that
// holds every waiting question (server/chat-approvals.ts) hears of it whichever screen it was given on.
const approvalKey = (profile: string, runId: string, requestId: string) => `stream:${profile}:${runId}:${requestId}`;
// Hermes numbers each go of a run (`execution_generation`, on the question itself) and takes an answer only with that same
// number: without it the answer is refused outright. A Hermes from before that sends none, and gets none back.
const goOf = new Map<string, number>(), GOES_KEPT = 600;
const answerRun = (profile: string, runId: string, choice: string, requestId?: string, signal?: AbortSignal) => {
  const go = requestId ? goOf.get(approvalKey(profile, runId, requestId)) : undefined;
  return call(profile, `/v1/runs/${encodeURIComponent(runId)}/approval`, { method: "POST", signal,
    body: JSON.stringify({ choice, ...(requestId ? { request_id: requestId } : {}), ...(go !== undefined ? { execution_generation: go } : {}) }) });
};
/** The buttons in the chat itself, where Hermes also offers a yes for the whole chat. (Its yes for good isn't given from
 *  the OS: nothing is allowed for ever by one press.) What was given is what the record says. An answer names its question
 *  whenever the OS holds one of that reply's (Hermes would otherwise give it to whichever waits first), and a step nobody
 *  could read is only ever told no. */
export async function approve(profile: string, runId: string, choice: unknown, requestId?: unknown) {
  const no = (code: number, message: string) => Object.assign(new Error(message), { code, plain: true });
  if (choice === "always") throw no(409, "“Always allow” is gone. Pick Allow once, or Allow for this chat."); // (a page from before)
  if (choice !== "once" && choice !== "session" && choice !== "deny") throw no(400, "Choose one of the buttons on the card.");
  const request = typeof requestId === "string" ? requestId : "", key = approvalKey(profile, runId, request);
  if (!request && chatApprovals.waitsUnder(approvalKey(profile, runId, ""))) throw no(409, "Open this chat again, then answer the question on the card.");
  if (choice !== "deny" && request && chatApprovals.find(chatApprovals.idOf(key))?.whole === false) throw no(409, chatApprovals.CANT_ALLOW);
  const send = () => took(answerRun(profile, runId, choice, request || undefined));
  try {
    if (request && chatApprovals.waits(chatApprovals.idOf(key))) await chatApprovals.give(chatApprovals.idOf(key), choice, send);
    else if (!await send()) throw no(409, "The agent isn't waiting on this one any more.");
    else if (request) chatApprovals.answered(key, choice);
  } catch (error) {
    if ((error as { plain?: unknown }).plain === true) throw error;
    console.error("crew chat: an answer didn't reach the agent:", (error as Error).message);
    throw no(502, "Your answer didn't reach the agent. Try again.");
  }
  return { ok: true };
}
/** Did that question take the answer? No: it wasn't waiting any more (Hermes refuses it, or says another landed first). */
async function took(sent: Promise<any>) {
  try { return (await sent)?.status !== "already_resolved"; }
  catch (error) { const status = (error as { status?: number }).status; if (status === 409 || status === 404) return false; throw error; }
}
/** Holds a stream's approval.request for every screen, and gives back the key it's held under. */
function approvalAsked(profile: string, session: string, p: any): string | null {
  const run = typeof p?.run_id === "string" ? p.run_id : "", request = typeof p?.request_id === "string" ? p.request_id : "";
  if (!run || !request) { // an older Hermes: only the buttons in the chat itself can answer it, so the owner is sent there
    activity.stands(profile, session, true);
    if (features.on("approvals") && !lookingAt(`comms:${profile}:${session}`)) notify({
      category: "approvals", urgency: "high", owner: true, key: `crew-approval:comms:${profile}:${session}:${request || run}`,
      title: `${config.hermes.profiles.find((x) => x.id === profile)?.name ?? profile} wants your OK`, body: "In your Crew chat. Open it to allow or deny.",
      url: `/?crew=chat&profile=${encodeURIComponent(profile)}&session=${encodeURIComponent(session)}`,
    });
    return null;
  }
  const key = approvalKey(profile, run, request), now = Date.now();
  if (Number.isInteger(p.execution_generation)) {
    goOf.set(key, p.execution_generation);
    if (goOf.size > GOES_KEPT) goOf.delete(goOf.keys().next().value!); // (the oldest)
  }
  const wait = typeof p.timeout_s === "number" && p.timeout_s > 0 ? p.timeout_s * 1000 : chatApprovals.WAIT_MS;
  chatApprovals.ask({
    key, profile, session, request, at: now, expires: now + wait, whole: typeof p.command === "string",
    command: typeof p.command === "string" ? p.command : "", reason: String(p.description ?? p.reason ?? ""),
    answer: (choice, signal) => took(answerRun(profile, run, choice, request, signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : undefined)),
  });
  return key;
}

export const rename = (profile: string, id: string, title: string) =>
  call(profile, `/api/sessions/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ title }) }).then((d) => { reread(stateDb(profile), id); renamed(profile, id, title); return d; });

export async function fork(profile: string, id: string) {
  const d = await call(profile, `/api/sessions/${encodeURIComponent(id)}/fork`, { method: "POST", body: "{}" });
  return { id: d?.session?.id ?? d?.id ?? d?.session_id };
}

// Hermes' /v1/skills can fail on one bad skill file; since the OS runs on the same host, fall back to reading SKILL.md files.
function skillsFromDisk(profile: string) {
  const home = join(homedir(), ".hermes");
  const root = profile === "default" ? join(home, "skills") : join(home, "profiles", profile, "skills");
  const out: { name: string; description: string; category: string }[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4 || !existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".")) continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name === "SKILL.md") {
        const fm = readFileSync(full, "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
        const get = (k: string) => fm.match(new RegExp(`^${k}:\\s*["']?(.+?)["']?\\s*$`, "m"))?.[1] ?? "";
        out.push({ name: get("name") || dir.split("/").pop()!, description: get("description"), category: dir.slice(root.length + 1).split("/")[0] ?? "" });
      }
    }
  };
  walk(root, 0);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function skills(profile: string) {
  try {
    const d = await call(profile, "/v1/skills");
    const list = Array.isArray(d) ? d : d?.data ?? d?.skills ?? [];
    if (list.length) return list.map((x: any) => ({ name: x.name, description: x.description ?? "", category: x.category ?? "" }));
  } catch {}
  return skillsFromDisk(profile);
}

// Images the owner attached: read from disk (media-safe roots only), downscale, inline as data URLs so the model sees them.
export async function imagePart(abs: string) {
  const sharp = (await import("sharp")).default;
  const buf = await sharp(abs).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
  return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${buf.toString("base64")}` } };
}

export async function imageParts(paths: string[]) {
  const { mediaPath } = await import("./media.ts");
  const parts = [];
  for (const path of paths.slice(0, 4)) {
    try { parts.push(await imagePart(await mediaPath(path))); } catch {}
  }
  return parts;
}

/** A streamed turn's steps' pictures (server/step-pictures.ts liveSteps): every Hermes event goes in, whole SSE events come out. */
export type LiveSteps = { event(name: string, data: unknown): void; take(): string[] };
const NO_LIVE: LiveSteps = { event() {}, take: () => [] };

// SSE passthrough: Hermes → browser. Aborts the upstream run when the browser disconnects.
// `extra` is the chat's runtime from server/crew-runtime.ts (model_options only, validated there) — never built from
// chat text, and it can't replace `input`. `onRun` sees each run.* event (usage, which model answered) on the way past.
// A reply that finishes (or fails) while no focused OS tab is showing this chat raises a Crew notification: who, and
// that it's there. Never the reply's words. A turn that stops on an approval raises an Approvals one the same way.
// `live` is this turn's steps' pictures (server/step-pictures.ts liveSteps, made by the caller just before this, so it reads
// the rows Hermes saves after that point). It's handed in, never imported here: step-pictures.ts reaches the add-ons
// (through linked.ts), and the add-ons import modules that import this one, so importing it here loaded the add-ons
// while those were still being set up (2026-12-09, test/addon-import-cycle.test.ts).
export async function stream(profile: string, id: string, req: IncomingMessage, res: ServerResponse, text: string, images: string[] = [],
  extra: Record<string, unknown> = {}, onRun?: (event: string, data: any) => void, live: LiveSteps = NO_LIVE,
  forwarded?: ForwardData, uncontested?: () => boolean) {
  const imgs = images.length ? await imageParts(images) : [];
  const input = imgs.length ? [{ type: "text", text }, ...imgs] : text;
  const commit = forwardCommit(profile, id, text, forwarded, uncontested);
  const r = await openChatStream(profile, id, input, extra);
  res.writeHead(r.status, {
    "content-type": r.headers.get("content-type") ?? "text/event-stream",
    "cache-control": "no-cache, no-transform", // no-transform keeps Caddy's gzip from buffering the stream
    "x-accel-buffering": "no",
  });
  if (!r.body) return res.end();
  // A proxy that compresses decides on the first bytes it's handed: over 512 and it compresses, and a compressed stream only
  // reaches the browser when the reply is over. Caddy before 2.7 ignores no-transform (Helios, in front of the OS, runs
  // 2.6.2), and Hermes' first event echoes the whole message. A short comment on its own first keeps the stream live.
  if (r.ok) {
    res.write(": open\n\n");
    await new Promise((ok) => setTimeout(ok, 100));
  }
  // Each step's pictures go to the page as an event of the OS's own (`os.step.pictures`, between Hermes' events, never
  // inside one) as soon as Hermes has saved them: Hermes' own step events carry no call id and the picture is past
  // where their preview stops, so the page can't tell them itself.
  const told = () => { for (const e of live.take()) if (!res.destroyed) res.write(e); };
  await readChatStream(profile, id, r, (event, data) => {
    commit(event, data);
    if (event.startsWith("run.")) onRun?.(event, data);
    if (r.ok) live.event(event, data);
  }, (chunk) => { if (!res.destroyed) res.write(chunk); }, { between: told });
  told();
  res.end();
}

function userRowsSince(db: DatabaseSync, root: string, after: number) {
  return db.prepare(`
    with recursive chain(id) as (
      select ? union
      select child.id from sessions child join sessions parent on parent.id=child.parent_session_id
      join chain on chain.id=parent.id where parent.end_reason='compression'
    )
    select id from messages where session_id in (select id from chain)
    and role='user' and id>? order by id desc limit 2`).all(root, after);
}

type ForwardRun = { user_message_id?: unknown; run_id?: unknown; session_id?: unknown; delivery_id?: unknown;
  user_message?: { role?: string; content?: unknown }; messages?: { role?: string }[] };

export function forwardCommit(profile: string, sid: string, wire: string, data?: ForwardData,
  uncontested: () => boolean = () => false, parts = [wire], recorded?: (mid: number) => void) {
  if (!data) return () => {};
  const path = stateDb(profile), initial = chatChain(profile, sid), root = initial.at(-1)!;
  let before: number | undefined;
  const source = uncontested() ? chatKnown(profile, root)?.source : null;
  if (source === "api_server" || source === "api") {
    let db: DatabaseSync | undefined;
    try {
      db = readable(path);
      before = Number(userRowsSince(db, root, 0)[0]?.id ?? 0);
    }
    catch { /* History unavailable. Only an explicit receipt can identify this turn. */ }
    finally { db?.close(); }
  }
  let run: string | undefined, echoed = false, explicit: number | undefined, saved = false;
  return (event: string, payload: ForwardRun) => {
    if (!payload || saved || !["run.started", "run.completed", "run.failed", "run.cancelled"].includes(event)) return;
    if (typeof payload.run_id === "string" && run !== undefined && payload.run_id !== run) return;
    const id = payload.user_message_id;
    if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
      if (explicit !== undefined && explicit !== id) return;
      explicit = id;
    }
    if (event === "run.started") {
      if (typeof payload.run_id === "string" && /^run_[a-f0-9]{32}$/.test(payload.run_id)) run = payload.run_id;
      const content = payload.user_message?.content;
      const words = Array.isArray(content) ? content.flatMap(p => p?.type === "text" && typeof p.text === "string" ? [p.text] : []).join("\n") : content;
      echoed = payload.user_message?.role === "user" && typeof words === "string"
        && canonicalForward(words) === canonicalForward(parts.join("\n"));
    }
    try {
      const effective = typeof payload.session_id === "string" ? chatChain(profile, payload.session_id) : initial;
      if (effective.at(-1) !== root) return;
      const sessions = [...new Set([...initial, ...effective])];
      let mid: number | null | undefined = explicit;
      if (mid === undefined && run && payload.run_id === run && event !== "run.started" && existsSync(path)) {
        const db = readable(path);
        try {
          mid = apiForwardRow(db, root, run);
          // Legacy API turns may lack admission receipts. Any second new user row or overlapping OS send
          // leaves attribution uncertain, including a rewritten send beside a byte-identical paste.
          if (mid === undefined && before !== undefined && uncontested() && echoed && event === "run.completed"
            && !payload.delivery_id && Array.isArray(payload.messages) && payload.messages.some(m => m?.role === "assistant")) {
            const rows = userRowsSince(db, root, before);
            if (rows.length === 1 && typeof rows[0].id === "number") mid = rows[0].id;
          }
        } finally { db.close(); }
      }
      if (typeof mid === "number") {
        saved = recordForward(profile, root, wire, data, mid, path, parts, sessions);
        if (saved) recorded?.(mid);
      }
    } catch { console.warn("[forward-history] Could not save a send receipt."); }
  };
}

export async function openChatStream(profile: string, id: string, input: string | unknown[], extra: Record<string, unknown> = {}, signal?: AbortSignal) {
  const key = guard(profile);
  // The browser leaving mid-reply (a refresh, a closed tab, a phone switching apps) never ends the turn: this keeps reading
  // Hermes' stream to the end, because Hermes interrupts a run whose stream is abandoned, and the run.* hooks below
  // (transcript, "replied" notification, context reading) still see it finish. Stopping a turn is /runs/:id/stop.
  return fetch(`${base(profile)}/api/sessions/${encodeURIComponent(id)}/chat/stream`, {
    method: "POST", signal,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({ ...extra, input }),
  });
}

export async function readChatStream(profile: string, id: string, r: Response, onEvent: (event: string, data: any) => void,
  onChunk?: (chunk: Uint8Array) => void, opts: { quiet?: () => boolean; between?: () => void } = {}) {
  if (!r.body) return;
  const dec = new TextDecoder();
  let buf = "", event = "";
  const asked: string[] = []; // the questions this reply stopped on (server/chat-approvals.ts)
  if (r.ok) activity.begin(profile, id); // the Crew list shows the chat working, and waiting on an approval (server/chat-activity.ts)
  try {
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      onChunk?.(chunk);
      if (!r.ok) continue;
      buf += dec.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (!line) event = "";
        else if (line.startsWith("data:")) {
          try {
            const data = JSON.parse(line.slice(5));
            const name = event || data?.event || data?.type || "";
            try { onEvent(name, data); } catch {}
            // its own words again, or its end: whatever it asked is settled. (Another step starting or ending isn't: an
            // agent runs several at once, and one can still be waiting on the owner.)
            if (asked.length && /^(assistant\.|run\.(completed|failed|cancelled)$)/.test(name)) for (const key of asked.splice(0)) chatApprovals.over(key);
            if (name !== "approval.request" && /^(tool|assistant|run|approval)\./.test(name)) activity.stands(profile, id, false);
            // (`quiet`: the reply is on screen somewhere other than its chat, e.g. the channel it was sent from)
            if ((name === "run.completed" || name === "run.failed") && !opts.quiet?.()) replied(profile, id, name === "run.completed");
            if (name === "approval.request") { const key = approvalAsked(profile, id, data); if (key) asked.push(key); }
          } catch {}
        }
      }
      // (`between`: the stream is between two events here, everything handed on so far whole)
      if (!buf && !event) opts.between?.();
    }
  } catch {} finally { for (const key of asked) chatApprovals.over(key); if (r.ok) activity.end(profile, id); }
}

/** The same notice for a reply that came back during a live call and wasn't heard before it ended (server/call-asks.ts). */
export const comeBack = replied;
function replied(profile: string, id: string, ok: boolean) {
  const where = `comms:${profile}:${id}`;
  if (lookingAt(where)) return; // he's reading it
  const name = config.hermes.profiles.find((p) => p.id === profile)?.name ?? profile;
  notify({
    category: "crew", title: ok ? `${name} replied` : `${name}'s reply didn't finish`, key: `crew:${where}`, windowMs: 60_000,
    body: ok ? "There's a new answer in your Crew chat." : "The run failed. Open the chat to see why.",
    url: `/?crew=chat&profile=${encodeURIComponent(profile)}&session=${encodeURIComponent(id)}`,
  });
}

export const stop = (profile: string, runId: string) =>
  call(profile, `/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", body: "{}" });
