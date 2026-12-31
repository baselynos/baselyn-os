// What an agent is stopped on right now and wants the owner's yes for ("Allow once?"), from any chat of theirs, held in
// one place so every screen has the same question: Today on the phone, Approvals, Needs You, and the chat it came from.
// (server/approvals.ts shows these beside the owner-action-center plugin's own requests, and sends the answer here.)
//
// Two ways in, and an answer always goes back the way its question came:
//   · a reply the OS carries (server/comms.ts readChatStream: a chat on the computer): Hermes' approval.request event
//   · a chat on the phone line (server/app-line/line-asks.ts): the agent's Baselyn plug-in, through the line
//
// Held in memory only. A question lives as long as the agent waits: it leaves when it's answered, when the reply ends or
// goes on, when the agent says it stopped waiting, or when its time is up (Hermes then tells the agent no). Another step
// starting or ending says nothing about it: an agent can run several at once, and one can be waiting while others go on.
// Only the owner answers, once or no. Nothing here ever answers for them, and an agent has no way in. (The buttons in the
// chat itself also offer a yes for the whole chat, as Hermes does: `lasts` notes it.)
import { createHash } from "node:crypto";
import { redact } from "./redact.ts";
import { plainStep, readable } from "../src/lib/plain-step.ts";

export type Choice = "once" | "deny";
/** What the chat's own card may give: a yes for the whole chat too. */
export type Given = Choice | "session";
export type Outcome = "waiting" | "approved" | "denied" | "expired" | "closed";
export type Question = {
  /** Which wait this is, the same each time it's told: "stream:<profile>:<run>:<request>" or "line:<profile>:<request>". */
  key: string; profile: string; session: string | null;
  /** The agent's own id for this question: what the chat's own card for it carries. */
  request: string;
  /** Exactly what will run, all of it (`whole: false` = the agent's side could not give all of it: never a yes here). */
  command: string; whole: boolean;
  /** Hermes' own words for why it stopped. Never shown: src/lib/plain-step.ts says it plainly. */
  reason: string;
  at: number; expires: number;
  /** Takes the owner's answer to the agent. True: that very question took it. False: it wasn't waiting any more. */
  answer: (choice: Choice, signal?: AbortSignal) => Promise<boolean>;
};
/** `lasts`: a yes given in the chat itself that covers more than this one step (for the whole chat). */
export type Held = Omit<Question, "answer" | "key"> & { id: string; title: string; why: string; outcome: Outcome; answeredAt: number | null; lasts: "chat" | null };

const ID = /^CH-[A-F0-9]{24}$/;
export const isId = (id: string) => ID.test(id);
export const idOf = (key: string) => "CH-" + createHash("sha256").update(key).digest("hex").slice(0, 24).toUpperCase();
/** Hermes waits 10 minutes at most unless its settings say otherwise; a question that doesn't say gets this. */
export const WAIT_MS = 10 * 60_000;
const KEEP = 50, MOST = 600, LONGEST_TIMER = 2 ** 31 - 1;
/** `going`: an answer is on its way to the agent. `ended`: the wait was over before that answer's end was known. */
type Row = { key: string; held: Held; answer: Question["answer"]; going: boolean; ended: boolean; timer?: NodeJS.Timeout };
const open = new Map<string, Row>();
let past: Held[] = [];
const asked = new Set<(held: Held) => void>(), changed = new Set<(profile: string) => void>();
const tell = <T>(all: Set<(value: T) => void>, value: T) => { for (const fn of all) { try { fn(value); } catch (e: any) { console.error("chat approvals:", e?.message ?? e); } } };
/** Called once for each question, as it's asked. */
export function onAsked(fn: (held: Held) => void) { asked.add(fn); return () => { asked.delete(fn); }; }
/** Called with the agent's profile whenever what waits there changes. */
export function onChange(fn: (profile: string) => void) { changed.add(fn); return () => { changed.delete(fn); }; }

/** `standing`: the agent's side says it waits right now (the phone line tells its whole list each time). One that had
 *  dropped off the list, because the line or the agent was away a moment, is then put back, with no second notice. One
 *  that came without all of its step, or before its chat was on record, is filled in once that is told. */
export function ask(q: Question, standing = false): string {
  const id = idOf(q.key), now = Date.now(), was = past.find((held) => held.id === id), row = open.get(id), whole = q.whole && readable(q.command);
  if (row && standing) {
    if (now < row.held.expires) row.ended = false; // (it waits after all)
    const fuller = whole && !row.held.whole, session = row.held.session ?? q.session;
    if (!fuller && session === row.held.session) return id;
    const step = plainStep(fuller ? q.reason : row.held.reason);
    row.held = { ...row.held, session, ...(fuller ? { command: redact(q.command), whole, reason: q.reason, title: step.title, why: step.why } : {}) };
    tell(changed, q.profile);
    return id;
  }
  if (row || was && !(standing && (was.outcome === "closed" || was.outcome === "expired"))) return id; // told again: it's the same wait, or it's over
  const expires = q.expires;
  if (expires <= now) return id;
  if (open.size >= MOST) for (const [oldest, one] of open) if (!one.going) { finish(oldest, "closed"); break; }
  const step = plainStep(q.reason);
  const held: Held = { id, profile: q.profile, session: q.session, request: q.request, command: readable(q.command) ? redact(q.command) : "", whole, reason: q.reason, at: q.at, expires,
    title: step.title, why: step.why, outcome: "waiting", answeredAt: null, lasts: null };
  open.set(id, { key: q.key, held, answer: q.answer, going: false, ended: false });
  untilItsTime(id);
  if (was) past = past.filter((held) => held !== was); else tell(asked, held);
  tell(changed, q.profile);
  return id;
}

/** Its own time, however long the agent waits: a timer holds 24 days at most, so a longer one goes in turns. */
function untilItsTime(id: string) {
  const row = open.get(id), left = row ? row.held.expires - Date.now() : 0;
  if (row && left > 0) row.timer = setTimeout(() => untilItsTime(id), Math.min(left, LONGEST_TIMER)).unref();
  else if (row) end(id);
}

/** The wait is over without an answer from here. One still on its way is let land first: it may be what ended it. */
function end(id: string) {
  const row = open.get(id);
  if (!row) return;
  if (row.going) row.ended = true; else finish(id, Date.now() >= row.held.expires - 2_000 ? "expired" : "closed");
}

function finish(id: string, outcome: Exclude<Outcome, "waiting">, lasts: Held["lasts"] = null) {
  const row = open.get(id);
  if (!row) return;
  open.delete(id);
  clearTimeout(row.timer);
  const answered = outcome === "approved" || outcome === "denied";
  past = [{ ...row.held, outcome, lasts, answeredAt: answered ? Date.now() : null }, ...past].slice(0, KEEP);
  tell(changed, row.held.profile);
}

/** The wait under this key is over without an answer from here: its time was up, or the agent went on. */
export const over = (key: string) => end(idOf(key));
const outcomeOf = (choice: Given) => choice === "deny" ? "denied" as const : "approved" as const;
const lastsOf = (choice: Given): Held["lasts"] => choice === "session" ? "chat" : null;
/** The agent took an answer to one this had already let go of (the chat's own card was still up): the record says so. */
export function answered(key: string, choice: Given) {
  const id = idOf(key), was = past.find((held) => held.id === id);
  if (!was || was.outcome === "approved" || was.outcome === "denied") return;
  past = past.map((held) => held === was ? { ...was, outcome: outcomeOf(choice), lasts: lastsOf(choice), answeredAt: Date.now() } : held);
  tell(changed, was.profile);
}

export const find = (id: string): Held | null => open.get(id)?.held ?? past.find((held) => held.id === id) ?? null;
export const waits = (id: string) => open.has(id);
/** Does anything asked under this start of a key wait (one run's questions)? */
export const waitsUnder = (start: string) => [...open.values()].some((row) => row.key.startsWith(start));
/** What waits (first to run out, first) and what ended lately (newest first). */
export function list() {
  const now = Date.now();
  return { waiting: [...open.values()].map((row) => row.held).filter((held) => held.expires > now).sort((a, b) => a.expires - b.expires), past };
}
/** The chats of one agent that stand still until the owner answers. */
export const sessions = (profile: string) => list().waiting.flatMap((held) => held.profile === profile && held.session ? [held.session] : []);

const no = (code: number, message: string) => Object.assign(new Error(message), { code, plain: true });
/** The owner allows only what they could read: said when a step came blank, or not all of it did. */
export const CANT_ALLOW = "This step can't be shown in full here, so it can't be allowed. Say no, and ask the agent to split it up.";
const ended = (held: Held) => held.outcome === "approved" ? "You already allowed this one." : held.outcome === "denied" ? "You already said no to this one."
  : held.outcome === "expired" ? "Time ran out before your answer, so the agent was told no." : "The agent isn't waiting on this one any more.";

/** The owner's answer, to that one question and nothing after it. Throws in plain words when it can't count. */
export const decide = (id: string, choice: Choice, signal?: AbortSignal) => give(id, choice, (row) => row.answer(choice, signal));
/** One way for every screen's answer, the chat's own card too: the question is held while the answer is on its way (the
 *  reply often goes on before the agent's side has said it took it), and what's written down is what was given. */
export async function give(id: string, choice: Given, send: (row: { answer: Question["answer"] }) => Promise<boolean>): Promise<Held> {
  const row = open.get(id);
  if (!row) { const was = find(id); throw no(was ? 409 : 404, was ? ended(was) : "That request isn't waiting any more."); }
  if (row.going) throw no(409, "Your answer is on its way.");
  if (row.held.expires <= Date.now()) { finish(id, "expired"); throw no(409, ended(find(id)!)); }
  if (choice !== "deny" && !row.held.whole) throw no(409, CANT_ALLOW);
  row.going = true;
  let took: boolean;
  try { took = await send(row); }
  catch (error) {
    row.going = false;
    if (!row.ended && Date.now() < row.held.expires) throw error; // (it still waits: the answer can be given again)
    end(id);
    throw no(409, ended(find(id)!));
  }
  row.going = false;
  if (took) finish(id, outcomeOf(choice), lastsOf(choice)); else end(id);
  const held = find(id)!;
  if (!took) throw no(409, ended(held));
  return held;
}
