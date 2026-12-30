// Questions the voice on a live call passes on to the full agent (server/realtime-voice.ts, the `look_deeper` tool).
//
// The voice on a call has a few quick lookups. Anything else goes, as the owner's own message, into a real chat with the
// agent: its memory, its tools and its own rules, and the answer stays in that chat. The call never waits for it.
//   • A call from a phone writes through the phone line, so the chat is on the phone like any other and its reply sends
//     the phone's normal notification. The agent's database keeps each finished message under the key it was sent with,
//     which is how the end is known exactly (nothing is guessed from the look of a chat).
//   • Any other call writes in a chat made here, read to its end from the agent's own stream, as Channels does.
//   • One chat per call, one question at a time: the next waits for the last one's answer. Hanging up stops nothing.
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as asks from "./asks.ts";
import * as comms from "./comms.ts";
import { config } from "./config.ts";
import * as crewRuntime from "./crew-runtime.ts";
import * as features from "./features.ts";
import { callNote } from "../src/lib/call-note.ts";

export type Outcome = { state: "done"; text: string } | { state: "failed" } | { state: "late" };
export type Question = {
  agent: string; text: string; key: string; chat: string | null;
  /** Words only this message has, so the agent's record of it can't be mistaken for another's. */
  mark: string;
};
export type Watch = {
  /** Given up on: far past any call. */
  signal: AbortSignal;
  /** The chat the question went into, as soon as there is one. */
  chat(id: string): void;
  /** The agent stopped for the owner's OK in its own chat (true), or goes on (false). */
  needs(waiting: boolean): void;
  /** Is the owner still on the call (so the answer will be heard, and needs no notification)? */
  onCall(): boolean;
};
export type Road = (q: Question, watch: Watch) => Promise<Outcome>;

/** The message the agent gets: the owner's own words, how the voice understood them when that is not the same, and the
 *  note. The chat shows all but the note (src/lib/call-note.ts). */
export function callMessage(code: string, said: string, question: string) {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return [said, plain(said) === plain(question) ? "" : `The voice took it as: ${question}`, callNote(code)].filter(Boolean).join("\n\n");
}
export const MAX_QUESTION = 1_500;
/** One being looked up and this many behind it. */
export const MAX_WAITING = 3;
/** After this long the caller is told it is taking a while. The next question still waits for it, and its answer is told
 *  if the call is still on. */
export const LATE_MS = 10 * 60_000;
const GIVE_UP_MS = 2 * 60 * 60_000;
const LOOK_MS = 1_500;

/** The caller's words, or the voice's question, as one plain paragraph. Never a command to the agent's own program ("/new"). */
export function questionOf(value: unknown): string {
  return typeof value !== "string" ? ""
    : value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim().replace(/^[/!\s]+/, "").slice(0, MAX_QUESTION).trim();
}

/** How the agent's own record says this message ended; null while it hasn't. Only the owner's own message from the phone
 *  line counts: written as them, by hand, under this key and with this message's own words in it, and only one. */
export function endOf(profile: string, key: string, mark: string): Outcome | null {
  const file = comms.stateDb(profile);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare(`select a.principal_id as principal, a.payload_json as payload, a.status as status, a.outcome as outcome, r.value as value
      from session_admissions a join sessions s on s.id = a.target_session_id
      left join state_meta r on r.key = 'gateway.admission.result.v1.' || a.admission_id
      where a.request_id = ? and s.source = 'bwapp'`).all(key) as { principal: string; payload: string; status: string; outcome: string | null; value: string | null }[];
    const mine = rows.filter(row => {
      try {
        const { text, native_text_v1: { source, event, automation } } = JSON.parse(row.payload); // the words sit beside the envelope, not in it
        const who = source.profile ?? null;
        return !automation && (who === null || who === profile) && source.platform === "bwapp" && source.user_id === "bwapp-owner"
          && source.chat_type === "dm" && source.thread_id == null && event.allow_gateway_control === false
          && source.message_id === key && event.message_id === key && event.user_id === "bwapp-owner"
          && row.principal === "messaging:" + JSON.stringify([who, "bwapp", source.chat_id, null, "bwapp-owner"])
          && typeof text === "string" && text.includes(mark);
      } catch { return false; }
    });
    if (!mine.length) return null;
    if (mine.length > 1) return { state: "failed" };
    const [row] = mine;
    if (row.status !== "terminal") return null;
    if (row.outcome !== "completed" || !row.value) return { state: "failed" };
    const said = JSON.parse(row.value)?.result?.final_response;
    return typeof said === "string" && said.trim() ? { state: "done", text: said } : { state: "failed" };
  } catch { return null; } // busy or being written: the next look asks again
  finally { db?.close(); }
}

const wait = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) return resolve();
  const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
  const timer = setTimeout(done, ms);
  timer.unref();
  signal.addEventListener("abort", done, { once: true });
});

const byLine: Road = async (q, watch) => {
  const { sayAsOwner } = await import("./app-line/owner-send.ts"); // (nothing of the phone line loads while it is off)
  const sent = await sayAsOwner({ agent: q.agent, text: q.text, key: q.key, ...(q.chat ? { talk: q.chat } : {}) }, watch.signal);
  watch.chat(sent.talk);
  while (!watch.signal.aborted) {
    const end = endOf(q.agent, q.key, q.mark);
    if (end) return end;
    await wait(watch.onCall() ? LOOK_MS : LOOK_MS * 4, watch.signal);
  }
  return { state: "late" };
};

const byOs: Road = async (q, watch) => {
  const sid = q.chat ?? (await comms.createSession(q.agent, watch.signal)).id;
  if (typeof sid !== "string" || !sid) return { state: "failed" };
  watch.chat(sid);
  let said = "", end = "";
  const ended = comms.runStarted(q.agent, sid);
  // The stream is read to its end, call or no call: the agent's program stops a run whose reader leaves.
  try {
    let extra: Record<string, unknown> = {};
    try { extra = await crewRuntime.extras(q.agent, sid); } catch { /* the agent's own model */ }
    const r = await comms.openChatStream(q.agent, sid, q.text, extra);
    let stopped = false;
    const read = comms.readChatStream(q.agent, sid, r, (event, data) => {
      if (event.startsWith("run.")) crewRuntime.observe(q.agent, sid, event, data);
      if (event === "approval.request") { stopped = true; return watch.needs(true); }
      if (stopped) { stopped = false; watch.needs(false); }
      if (event === "assistant.completed" && typeof data?.content === "string") said = data.content;
      else if (event === "run.completed" || event === "run.failed" || event === "run.cancelled") end = event;
    }, undefined, { quiet: watch.onCall });
    // Given up on: no longer waited for, but still read, so the work itself is never cut off.
    const gaveUp = new Promise<true>(resolve => watch.signal.addEventListener("abort", () => resolve(true), { once: true }));
    read.catch(() => {});
    if (await Promise.race([read, gaveUp])) return { state: "late" };
    return end === "run.completed" && said.trim() ? { state: "done", text: said } : { state: "failed" };
  } catch { return { state: "failed" }; }
  finally { ended(); }
};

/** Which way a call's questions go: through the phone line for a phone, so the chat is on the phone; else a chat here. */
export const roadFor = (phone: boolean): Road => (phone && config.appLine.configured && features.on("appLine") ? byLine : byOs);

/** "needs" and "settled" are about something waiting for the owner's OK, under an id of its own; the rest about a question. */
export type AskState = "waiting" | "working" | "needs" | "settled" | "done" | "failed" | "late";
export type AskUpdate = {
  id: string; question: string; state: AskState; chat?: string;
  /** The answer; for "needs", all of what would be done. */
  text?: string;
  /** What is waiting for the owner's OK, in one line. */
  title?: string;
  /** It can be answered from the call: `tap(id)`. */
  tap?: true;
  /** Not a question but something the owner has just approved. */
  job?: true;
};
type Item = { id: string; question: string; text: string; code: string; key: string; job?: true };
type Offer = { question: string; title: string; text: string; tap: boolean };
export type CallAsks = ReturnType<typeof openCallAsks>;

/** Ten letters and digits nobody could guess, without the ones that look alike. */
const newCode = () => "CALL-" + Array.from(randomBytes(10), b => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");

/** One call's questions. `hear` is told about each as it moves, until the call is left. `chat`: the chat the call was made
 *  from, where its questions go. */
export function openCallAsks(agent: string, road: Road, hear: (u: AskUpdate) => void, opts: { missed?: (u: AskUpdate) => void; chat?: string } = {}) {
  const line: Item[] = [];
  const offered = new Map<string, Offer>(); // Asks this call led to, still open
  let working: Item | null = null;
  let chat: string | null = opts.chat ?? null, reached = false, on = true;
  const tell = (u: Omit<AskUpdate, "chat">) => {
    if (on) hear({ ...u, ...(chat && reached ? { chat } : {}) });
  };
  const about = ({ id, question, job }: Item) => ({ id, question, ...(job ? { job } : {}) });
  const offer = (id: string, { question, title, text, tap }: Offer): AskUpdate =>
    ({ id, question, title, state: "needs", ...(text ? { text } : {}), ...(tap ? { tap: true as const } : {}) });

  // Only an Ask that carries the mark of the question being worked on is this call's: the same agent may be filing others
  // from other chats. One settled anywhere (here, in Asks, on the phone, by the agent) is off the call too.
  const unlisten = asks.onAskChanged((a, call) => {
    const known = offered.get(a.id);
    if (known) {
      if (a.status === "waiting") return;
      offered.delete(a.id);
      return tell({ id: a.id, question: known.question, title: known.title, state: "settled" });
    }
    if (!working || call !== working.code || a.profile !== agent || a.status !== "waiting") return;
    // As on the phone: a step with nothing said under its one line has nothing to read before a yes.
    const mine = { question: working.question, title: a.title, text: a.detail, tap: a.kind === "go" && !!a.detail };
    offered.set(a.id, mine);
    tell(offer(a.id, mine));
  });

  async function run() {
    if (working) return;
    const next = working = line.shift() ?? null;
    if (!next) return;
    tell({ ...about(next), state: "working" });
    const stop = new AbortController(), okay = { id: `${next.id}-ok`, question: next.question };
    const late = setTimeout(() => tell({ ...about(next), state: "late" }), LATE_MS);
    const giveUp = setTimeout(() => stop.abort(), GIVE_UP_MS);
    late.unref();
    giveUp.unref();
    let end: Outcome, stopped = false;
    const needs = (waiting: boolean) => {
      if (waiting === stopped) return;
      stopped = waiting;
      tell({ ...okay, state: waiting ? "needs" : "settled" });
    };
    try {
      end = await road({ agent, text: next.text, key: next.key, chat, mark: next.job ? next.text : next.code },
        { signal: stop.signal, chat: id => { chat = id; reached = true; }, needs, onCall: () => on });
    } catch {
      end = { state: "failed" };
      if (!reached) chat = null; // the chat the call came from can't be written in: the next question gets one of its own
    }
    clearTimeout(late);
    clearTimeout(giveUp);
    needs(false);
    working = null;
    tell({ ...about(next), ...end });
    void run();
  }

  function add(item: Item): { id: string; state: "working" | "waiting" } {
    const busy = !!working;
    line.push(item);
    if (busy) tell({ ...about(item), state: "waiting" });
    else void run();
    return { id: item.id, state: busy ? "waiting" : "working" };
  }

  return {
    /** Takes a question: `said`, the owner's own words as heard, and how the voice understood them. "full": too many are
     *  waiting already. */
    ask(question: string, said: string): { id: string; state: "working" | "waiting" } | { state: "full" } {
      if (line.length >= MAX_WAITING) return { state: "full" };
      const code = newCode(), id = randomUUID();
      return add({ id, question, code, key: `call-${id}`, text: callMessage(code, said, question) });
    },
    /** The owner tapped Approve or Not Now on something this call led to. A real tap, never the voice. Approved, the agent
     *  is told in this call's own chat to do just what the card showed, and how it went is brought back like an answer. Too
     *  much waiting already: nothing is recorded, and the card is handed back to be tapped again. Being sent from the
     *  phone's Asks, or tried there: this card no longer answers it, so it can never run twice. */
    tap(id: string, yes: boolean): AskUpdate | null {
      const known = offered.get(id);
      if (!on || !known?.tap) return null;
      if (yes && line.length >= MAX_WAITING) return offer(id, known);
      if (asks.sentBefore(id)) { known.tap = false; return offer(id, known); }
      const now = asks.find(id);
      if (!now || now.title !== known.title || now.detail !== known.text) return null; // a yes is only for what was shown
      let said: ReturnType<typeof asks.answer>;
      try { said = asks.answer(id, { answer: yes ? "go" : asks.NOT_NOW }); } // (the listener above settles the card)
      catch { return null; } // settled somewhere else a moment ago: the card has gone
      if (said.send) add({ id: randomUUID(), question: known.title, text: asks.handoffOnCall(said.ask), code: newCode(), key: asks.sendKey(id), job: true });
      return null;
    },
    busy: () => working !== null || line.length > 0,
    /** The call is over. What was asked still goes, and its answer lands in the chat. `unsaid`: came back during the
     *  call and was never heard, so it is told the way a finished chat is. */
    leave(unsaid: AskUpdate[] = []) {
      if (!on) return;
      on = false;
      unlisten();
      offered.clear();
      for (const u of unsaid) if (u.state === "done" || u.state === "failed") opts.missed?.(u);
    },
  };
}
