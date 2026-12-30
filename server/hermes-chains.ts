// What makes Hermes' sessions into chats, from their rows alone: no file, no database and no config in here, so the
// thread that reads Hermes' databases (server/hermes-worker.ts) and the OS itself go by the very same rules.
import type { Sess } from "./hermes-sessions.ts";

/** The agents' own runs: scheduled, handed to another agent, a tool's. Never on the Crew list. */
export const HIDDEN_SOURCES = new Set(["cron", "subagent", "acp", "system", "webhook"]);

/** A session that is part of a chat on the Crew list and the phone's talks list: not hidden, not a run handed to another
 *  agent (delegated), not a group's own chat. */
export const listed = (s: Sess) => !s.hidden && !s.dl && !(s.source === "api_server" && (s.title ?? "").startsWith("Group: "));

/** Sessions → chats: a session Hermes went on with after compressing another is that same chat, filed under the first. */
export function hermesChains(rows: Sess[]) {
  const byId = new Map(rows.map((s) => [s.id, s]));
  const groups = new Map<string, { root: Sess; parts: Sess[] }>();
  const eligible = rows.filter(listed).sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0));
  for (const part of eligible) {
    let root = part;
    for (let i = 0; i < 64 && root.parent_session_id; i++) {
      const parent = byId.get(root.parent_session_id);
      if (!parent || parent.end_reason !== "compression") break;
      root = parent;
    }
    const chain = groups.get(root.id);
    if (chain) chain.parts.push(part);
    else groups.set(root.id, { root, parts: [part] });
  }
  return [...groups.values()];
}
