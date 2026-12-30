// The phone line's door to the Crew list's read / unread / done. The line
// service (bw-app home/src/filing.ts) runs beside the OS and keeps its phones' talks; this OS keeps the one record of
// what the owner has read, marked unread and put away (server/chat-filing.ts), so the line asks here and tells here.
// It travels on the line's private socket (socket.ts), outside any one phone. The line is the boundary: it decides which
// phone may see which agent and which Hermes sessions (its history rule), and this door acts only inside the refs it is
// handed (line-filing-adapter.ts). Every value is checked before anything is read or written.
//
//   line → OS  { t: "chat.filing", id, op, ... }       answered { id, filing: Answer } or { id, error: { kind, say } }
//     op "watch"    agents: [agent] (≤ 64)            which agents' changes to be told about (on this connection);
//                                                     answers { v: 2, watching: [agent] }. A connection says it before
//                                                     it writes: until then every write is refused (a line that speaks
//                                                     an older shape never writes).
//     op "state"    talks: [Ref] (≤ 200)
//     op "read"     talks: [Ref & { upTo, rev }] (≤ 40)   upTo: the Hermes row the phone had on screen
//     op "unread"   talks: [Ref & { rev }] (≤ 40)
//     op "settle"   talks: [Ref & { rev }] (≤ 40), settled: boolean
//     op "readAt"   talks: [Ref & { rev }] (≤ 40), at: seconds   "Mark all read" pressed at `at` (within the last 2 min):
//                                                     exactly these talks, each up to what Hermes had saved by then
//     Ref = { id: the line's talk id (echoed back), agent, sessions: [Hermes session id] (1–64) }, at most 2,000
//     sessions a request. rev (required on every write): the revision of the talk's record the press was made on; a
//     record changed since wins (refused "stale").
//     Answer = { v: 2, people, talks: [{ id, unread, done, settled, eligible, rev, marked }], busy: [id], none: [id],
//       refused: [{ id, why: "stale" | "row" | "late" }] }: every talk asked is in exactly one of the four.
//       busy: try again (a locked database, counts that couldn't be read, out of time); none: this OS doesn't speak
//       for it (another agent, sessions it doesn't have, a chat the ref doesn't hold whole); the line keeps its own
//       record for those. marked: the owner has read, marked unread or put away this talk on the OS already.
//   OS → line  { t: "chat.filing.changed", agents: [agent] }: something changed for these agents (only ones the line is
//     watching): a mark on the web, an answer Hermes saved from anywhere, a snooze that ran out. No talk or session ids:
//     the line asks again about the talks it holds. Never carries an `id`, so a line from before this door drops it.
// An OS without this door answers "chat.filing" with an error (no device): the line then keeps its own state.
import * as features from "../features.ts";
import { config } from "../config.ts";
import * as filing from "../chat-filing.ts";
import { PEOPLE, settle } from "../chat-marks.ts";
import { Request, snoozes, topOf, type Outcome, type TalkRef } from "./line-filing-adapter.ts";

const MAX_STATE = 200, MAX_WRITE = 40, MAX_SESSIONS = 64, MAX_TOTAL = 2000, MAX_AGENTS = 64, WAIT_MS = 300;
const LOOK_MS = 2000; // how often the door looks for answers Hermes saved while the line is connected
const LATE_S = 120, AHEAD_S = 5; // how old a "Mark all read" may be when it arrives, and how far ahead of this clock
const SESSION = /^[\w.:@+-]{1,200}$/, REV = /^[0-9a-f]{16}$/;
type Ref = { id: string; agent: string; sessions: string[]; upTo?: number; rev?: string };
type Answer = { id: string; filing: Record<string, unknown> } | { id: string; error: { kind: string; say: string } };

const refused = (id: string, say = "Your OS couldn't read that request.", kind = "failed"): Answer => ({ id, error: { kind, say } });
const talkId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\p{C}]/u.test(v);
const agents = () => new Set(config.hermes.profiles.map((p) => p.id));

function refs(list: unknown, max: number, write = false, needUpTo = false): Ref[] | null {
  if (!Array.isArray(list) || !list.length || list.length > max) return null;
  const out: Ref[] = [], ids = new Set<string>();
  let total = 0;
  for (const r of list) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    const { id, agent, sessions, upTo, rev } = r as Record<string, unknown>;
    if (!talkId(id) || ids.has(id) || typeof agent !== "string" || agent.length > 200 || !Array.isArray(sessions) || !sessions.length
      || sessions.length > MAX_SESSIONS || !sessions.every((s) => typeof s === "string" && SESSION.test(s))) return null;
    if (upTo !== undefined && !(Number.isSafeInteger(upTo) && (upTo as number) >= 0)) return null;
    if (needUpTo !== (upTo !== undefined)) return null; // a read names what reached the screen; nothing else carries one
    if (write ? !(typeof rev === "string" && REV.test(rev)) : rev !== undefined) return null; // every write says what it was made on
    total += sessions.length;
    if (total > MAX_TOTAL) return null;
    ids.add(id);
    out.push({ id, agent, sessions: [...new Set(sessions as string[])], ...(upTo !== undefined && { upTo: upTo as number }), ...(rev !== undefined && { rev: rev as string }) });
  }
  return out;
}

/** One connection's door: answers the line's requests and tells it what changed for the agents it watches. */
export function door(send: (frame: unknown) => void) {
  const watching = new Set<string>();
  let watched = false; // this connection has said what to watch: it speaks this door's shape, so it may write
  let own = false; // this door's own writes: the line knows what it did
  let due: ReturnType<typeof setTimeout> | undefined, moved = new Set<string>();
  const flush = () => {
    due = undefined;
    const list = [...moved].filter((a) => watching.has(a));
    moved = new Set();
    if (list.length && features.on("crew")) send({ t: "chat.filing.changed", agents: list });
  };
  const tell = (agent: string) => {
    if (!watching.has(agent)) return;
    moved.add(agent);
    due ??= setTimeout(flush, WAIT_MS);
  };

  function answer(id: string, list: Ref[], each: (req: Request, ref: TalkRef, r: Ref) => Outcome): Answer {
    const known = agents(), req = new Request(), talks: unknown[] = [], busy: string[] = [], none: string[] = [], no: unknown[] = [];
    own = true;
    try {
      for (const r of list) {
        const ref = { profile: r.agent, sessions: r.sessions, person: r.id.startsWith("a:") }; // a: the phone started it
        const out: Outcome = !known.has(r.agent) ? { none: true } : req.late ? { busy: true } : each(req, ref, r);
        if ("state" in out) talks.push({ id: r.id, ...out.state });
        else if ("busy" in out) busy.push(r.id);
        else if ("none" in out) none.push(r.id);
        else no.push({ id: r.id, why: out.refused });
      }
    } finally { own = false; req.close(); }
    return { id, filing: { v: 2, people: PEOPLE, talks, busy, none, refused: no } };
  }

  /** Before `handle`: the chats of the agents a request names, as they are now (waited for a moment at most; after that
   *  what was last read answers, and an agent never read is `busy`). Nothing is checked here: `handle` does. */
  async function ready(frame: Record<string, unknown>) {
    if (!features.on("crew") || !Array.isArray(frame.talks)) return;
    const named = new Set(frame.talks.slice(0, MAX_STATE).map((t) => t?.agent)), profiles = [...agents()].filter((id) => named.has(id));
    if (profiles.length) await settle({ profiles });
  }
  function handle(frame: Record<string, unknown>): Answer {
    const id = typeof frame.id === "string" && frame.id.length <= 180 ? frame.id : "";
    if (!id) return refused("");
    if (!features.on("crew")) return refused(id, "Crew is off on your OS.", "off");
    try {
      switch (frame.op) {
        case "state": {
          const list = refs(frame.talks, MAX_STATE);
          return list ? answer(id, list, (req, ref) => req.state(ref)) : refused(id);
        }
        case "read": case "unread": case "settle": case "readAt": {
          if (!watched) return refused(id, "Say what to watch before writing.");
          const list = refs(frame.talks, MAX_WRITE, true, frame.op === "read");
          if (!list || (frame.op === "settle" && typeof frame.settled !== "boolean")) return refused(id);
          const at = frame.at, now = Date.now() / 1000;
          if (frame.op === "readAt" && !(typeof at === "number" && Number.isFinite(at) && at <= now + AHEAD_S)) return refused(id);
          return answer(id, list, (req, ref, r) =>
            frame.op === "read" ? req.read(ref, r.upTo!, r.rev!)
              : frame.op === "unread" ? req.unread(ref, r.rev!)
                : frame.op === "settle" ? req.settle(ref, frame.settled as boolean, r.rev!)
                  : (at as number) < now - LATE_S ? { refused: "late" } : req.readAt(ref, at as number, r.rev!));
        }
        case "watch": {
          const want = frame.agents, known = agents();
          if (!Array.isArray(want) || want.length > MAX_AGENTS || !want.every((a) => typeof a === "string" && a.length <= 200)) return refused(id);
          watching.clear();
          for (const a of want as string[]) if (known.has(a)) watching.add(a);
          watched = true;
          // The starting point is now: an answer Hermes saves from here on is told, even one before the next look.
          tops.clear();
          for (const a of watching) { const top = topOf(a); if (top !== undefined) tops.set(a, top); }
          return { id, filing: { v: 2, watching: [...watching] } };
        }
        default: return refused(id);
      }
    } catch { return refused(id, "Your OS couldn't read its chat list just now. Try again in a moment.", "busy"); }
  }

  // Marks changed anywhere but this door (the web's list, the OS's own phone talks): tell the agent's watcher.
  let snoozeDirty = true;
  const stop = filing.onChange((cid) => {
    snoozeDirty = true;
    if (!own && cid.startsWith("h:")) tell(cid.split(":")[1]);
  });
  // Answers Hermes saved and snoozes that ran out don't touch the record: one max(id) per watched agent every LOOK_MS.
  const tops = new Map<string, number>();
  let last = Date.now(), next = Infinity;
  const look = setInterval(() => {
    if (!features.on("crew") || !watching.size) { tops.clear(); return; }
    const now = Date.now();
    try {
      for (const agent of watching) {
        const top = topOf(agent);
        if (top === undefined) continue; // unreadable just now: look again next time
        if (tops.has(agent) && tops.get(agent) !== top) tell(agent);
        tops.set(agent, top);
      }
      if (snoozeDirty || now >= next) {
        const s = snoozes(last, now);
        snoozeDirty = false;
        next = s.next;
        for (const agent of s.due) tell(agent);
        last = now;
      }
    } catch { /* one bad look never stops the next */ }
  }, LOOK_MS);
  look.unref?.();
  return { ready, handle, stop: () => { stop(); clearTimeout(due); clearInterval(look); } };
}
