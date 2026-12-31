// What an agent stops to ask the owner in a chat on the phone line ("Allow once?"). The line tells the OS everything
// that waits, all of it each time (`agent.asks`), and server/chat-approvals.ts holds it beside what is asked on the
// computer, so every screen has the same question. The owner's answer goes back over the same link to that one question
// (`agent.answer`): once or no, never words. An older line never says it, and nothing changes for it.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as chatApprovals from "../chat-approvals.ts";
import { stateDb } from "../comms.ts";
import { config } from "../config.ts";
import * as features from "../features.ts";

const ID = /^[A-Za-z0-9_.:-]{1,160}$/, MOST = 256, COMMAND = 40_000, REASON = 4_000, ANSWER_MS = 20_000;
type Told = { agent: string; id: string; talk: string; command: string; description: string; at: number; expires: number; whole: boolean };
const words = (value: unknown, most: number): value is string => typeof value === "string" && value.length <= most;
const told = (value: any): value is Told => !!value && typeof value === "object" && words(value.id, 160) && ID.test(value.id)
  && words(value.agent, 160) && config.hermes.profiles.some((p) => p.id === value.agent) && words(value.talk, 256) && !!value.talk
  && words(value.command, COMMAND) && words(value.description, REASON) && Number.isSafeInteger(value.at) && Number.isSafeInteger(value.expires)
  && typeof value.whole === "boolean";

/** The chat this talk is in the agent's own record, as Crew lists it. Null while it isn't there: the question shows anyway. */
function sessionOf(agent: string, talk: string): string | null {
  const file = stateDb(agent);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec("pragma busy_timeout = 500");
    return (db.prepare("select id from sessions where source = 'bwapp' and chat_id = ? order by started_at desc limit 1").get(talk) as { id: string } | undefined)?.id ?? null;
  } catch { return null; } // an older Hermes, or busy
  finally { db?.close(); }
}

// What the line said last, and the keys it stands for. It outlives a dropped link: the agent still waits, and the next
// link tells the list again. Approvals switched off lets go of all of it, and switched on again takes it up from here.
let latest = new Set<string>(), said: { list: unknown[]; part: boolean } = { list: [], part: false }, on = features.on("approvals");
features.onChange(() => { if (on !== features.on("approvals")) { on = !on; take(said.list, said.part); } });
type Give = (ask: Told, choice: chatApprovals.Choice, signal?: AbortSignal) => Promise<boolean>;
let give: Give | undefined;
const away = () => new Error("the phone line is not connected");

/** `part`: more waits than the line had room for, so one that's missing isn't over (it leaves when its time is up). */
function take(list: unknown[], part: boolean) {
  said = { list, part };
  const now = Date.now(), here = features.on("approvals"), keys = new Set<string>();
  for (const ask of here ? list.slice(0, MOST).filter(told) : []) {
    const key = `line:${ask.agent}:${ask.id}`;
    keys.add(key);
    chatApprovals.ask({
      key, profile: ask.agent, session: sessionOf(ask.agent, ask.talk), request: ask.id, command: ask.command, whole: ask.whole,
      reason: ask.description, at: Math.min(now, ask.at), expires: ask.expires,
      async answer(choice, signal) { if (!give) throw away(); return give(ask, choice, signal); },
    }, true);
  }
  const before = latest;
  if (here && (part || list.length > MOST)) { latest = new Set([...before, ...keys]); return; }
  latest = keys;
  for (const key of before) if (!keys.has(key)) chatApprovals.over(key);
}

/** The OS end of it on the line's private link (see socket.ts). */
export function asksLink(send: (frame: unknown) => boolean) {
  const pending = new Map<string, { resolve: (taken: boolean) => void; reject: (error: unknown) => void; finish: () => void }>();
  const answer: Give = (ask, choice, signal) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    if (pending.size >= 16) throw away();
    const id = randomUUID();
    const finish = () => { pending.delete(id); clearTimeout(timer); signal?.removeEventListener("abort", abort); };
    const abort = () => { finish(); reject(signal?.reason ?? away()); };
    const timer = setTimeout(abort, ANSWER_MS).unref();
    pending.set(id, { resolve, reject, finish });
    signal?.addEventListener("abort", abort, { once: true });
    if (!send({ t: "agent.answer", id, agent: ask.agent, talk: ask.talk, ask: ask.id, choice })) abort();
  });
  give = answer;
  return {
    asks(frame: { asks?: unknown; more?: unknown }) { if (Array.isArray(frame.asks)) take(frame.asks, frame.more === true); },
    result(frame: { id?: unknown; ok?: unknown; taken?: unknown }) {
      const entry = typeof frame.id === "string" ? pending.get(frame.id) : undefined;
      if (!entry) return;
      entry.finish();
      if (frame.ok === true && typeof frame.taken === "boolean") entry.resolve(frame.taken); else entry.reject(away());
    },
    close() {
      if (give === answer) give = undefined;
      for (const entry of pending.values()) { entry.finish(); entry.reject(away()); }
    },
  };
}
