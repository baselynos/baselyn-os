// Crew live — a Crew chat on screen shows each step of a reply about a second after Hermes saves it (her notes, each
// tool call, the answer), wherever the turn started: this tab, the phone, Discord. Discord-quick, without every tab
// asking every few seconds.
//   Hermes saves a turn as it goes (the message when it starts, each tool round before it runs, the answer at the end)
//   in the profile's state.db. Once a second, for the chats an open tab is showing (presence, server/notify.ts), this
//   looks at the database's newest message id; only when that moved does it read each shown session's newest row (one
//   indexed lookup each, read-only) and tell the tabs showing a session that changed: `crew` on the notify stream. The
//   tab then reloads that chat's history. `crew-sessions` says a profile's chat list changed (a new conversation, new
//   activity in one), at most every few seconds per profile.
// Nothing is read while no tab is in a Crew chat, and nothing here ever writes to Hermes' files.
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { config } from "./config.ts";
import { stateDb } from "./comms.ts";
import { HIDDEN_SOURCES } from "./hermes-chains.ts";
import { copyOf, serving, settleSessions } from "./hermes-mirror.ts";
import { tableOf } from "./hermes-sessions.ts";
import { showing, tell } from "./notify.ts";
import { every } from "./timers.ts";
import * as features from "./features.ts";
import { watch as watchMarks } from "./chat-marks.ts";

const LIST_EVERY_MS = 3000; // a busy turn moves the chat list on every step; the list doesn't need to redraw that often
const top = new Map<string, number>(); // profile → its database's newest message id at the last look
const tips = new Map<string, number>(); // "profile:session" → that session's newest message id the tabs were told about
const lists = new Map<string, { at: number; told: number }>(); // profile → newest chat activity told, and when
/** When a chat on the list was last active, from the sessions the OS keeps (asked of the database it would read them all).
 *  Null while those are from before message `hi`: they're read again, and the next pass has them. */
function newest(file: string, hi: number) {
  if (serving() && (copyOf(file)?.top ?? -1) < hi) { void settleSessions([file]); return null; }
  let at = 0;
  for (const s of tableOf(file)?.rows.values() ?? []) if (!HIDDEN_SOURCES.has(s.source)) at = Math.max(at, s.last_activity_at ?? s.started_at ?? 0);
  return at;
}

/** The Crew chats open tabs are showing, by profile ("" = a new chat, not saved yet: only its list). */
function shown() {
  const out = new Map<string, Set<string>>();
  for (const w of showing()) {
    const m = /^comms:([^:]+):(.*)$/.exec(w);
    if (!m || !config.hermes.profiles.some((p) => p.id === m[1])) continue;
    (out.get(m[1]) ?? out.set(m[1], new Set()).get(m[1])!).add(m[2]);
  }
  return out;
}

export function pass(now = Date.now()) {
  const want = shown();
  for (const k of tips.keys()) if (!want.get(k.slice(0, k.indexOf(":")))?.has(k.slice(k.indexOf(":") + 1))) tips.delete(k); // nobody's looking
  if (!want.size) return "no Crew chat open";
  let told = 0;
  const failed: string[] = [];
  for (const [p, sids] of want) {
    const file = stateDb(p);
    if (!existsSync(file)) continue;
    let db: DatabaseSync | null = null;
    try { // one profile's database being unreadable (mid-restore, say) never holds up the others
      db = new DatabaseSync(file, { readOnly: true });
      const hi = (db.prepare("select max(id) as n from messages").get() as { n: number | null }).n ?? 0;
      const moved = top.get(p) !== hi;
      top.set(p, hi);
      for (const sid of sids) {
        if (!sid) continue;
        const k = `${p}:${sid}`;
        if (!moved && tips.has(k)) continue; // nothing saved anywhere since the last look
        const n = (db.prepare("select max(id) as n from messages where session_id = ?").get(sid) as { n: number | null }).n ?? 0;
        if (tips.get(k) === n) continue;
        tips.set(k, n); // a first look tells too: a row that landed while the tab was loading isn't missed
        tell((w) => w === `comms:${p}:${sid}`, "crew", { profile: p, session: sid });
        told++;
      }
      const l = lists.get(p);
      if ((moved || !l) && (!l || now - l.told >= LIST_EVERY_MS)) {
        const at = newest(file, hi);
        // (what landed since the tab loaded its list can't be told apart then: the next pass tells it once)
        if (at === null) { top.set(p, -1); if (!l) lists.set(p, { at: -1, told: 0 }); }
        else if (!l) lists.set(p, { at, told: 0 }); // the tab loaded its list just now
        else if (l.at !== at) { lists.set(p, { at, told: now }); tell((w) => w.startsWith(`comms:${p}:`), "crew-sessions", { profile: p }); }
      } else if (moved && l) top.set(p, -1); // held back by the list's pace: look again next pass
    } catch (e: any) {
      top.delete(p);
      failed.push(`${p}: ${e?.message ?? e}`);
    } finally { db?.close(); }
  }
  const note = told ? `${told} chat${told === 1 ? "" : "s"} updated` : "watching";
  return failed.length ? { note: `${note} · couldn't read ${failed.join("; ")}`, warn: true } : note;
}

// (each pass also keeps the Crew list's marks told, server/chat-marks.ts: one loop, not two looking at the same files)
every("crew-live", "Crew live updates", 1000, () => { watchMarks(); return pass(); }, {
  first: 1000, what: "Tells an open Crew chat the moment Hermes saves a new step of a reply", on: () => features.on("crew"),
});
