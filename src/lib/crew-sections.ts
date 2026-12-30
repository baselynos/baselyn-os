// How the Crew page's chat list is sorted (src/views/crew/list.tsx), one rule in one place: what waits for the owner is
// first, then what's being worked on, then what's new, then the rest by time. Pure, so it's tested without a page
// (test/crew-sections.test.ts). The chats and their last words come from the server (server/crew-list.ts), their marks
// from src/lib/chat-marks.ts, the rooms from src/views/rooms.tsx.
import type { ChatState } from "./chat-marks.ts";

export type ListedChat = {
  profile: string; id: string; title: string | null; source: string | null; /** seconds */ lastActivity: number | null;
  /** its newest words, one plain line; `mine`: they're the owner's */
  line: string | null; mine?: true;
  /** the agent's newest reply ends on a question for the owner (or answers to pick from), a week old at most */
  asks?: true;
  /** agents talking among themselves (a one-shot, the council): nobody is waiting for the owner there */
  own?: true;
};
export type ChatList = { chats: ListedChat[]; away: string[] };
/** What the list needs to know of a room. */
export type ListedRoom = { id: string; name: string; members: string[]; updatedAt: string; running: boolean; needsYou: boolean; last: { from: string; text: string; at: string } | null; origin?: { project: string | null } | null };
/** Something an agent is waiting on that isn't a chat: an approval, a question, a key. */
export type Waiting = { id: string; agent: string; agentId: string; profile: string | null; title: string; what: string; at: number };

export type Item = { key: string; at: number } & (
  | { kind: "chat"; chat: ListedChat; state: ChatState }
  | { kind: "room"; room: ListedRoom }
  | { kind: "waiting"; waiting: Waiting });
export type SectionId = "needs" | "working" | "new" | "pinned" | "earlier" | "done" | "own";
export type Sections = Record<SectionId, Item[]>;

export const chatKey = (profile: string, session: string) => `c:${profile}/${session}`;
export const roomKey = (id: string) => `r:${id}`;

/** Where a chat goes. An answer under way is work whatever was asked before it; a question waits until it's answered,
 *  put away, or a week old (the server stops saying so then). */
export function sectionOf(chat: ListedChat, state: ChatState): SectionId {
  if (state.mark === "needs") return "needs";
  if (chat.own) return "own";
  if (state.mark === "working") return "working";
  if (state.done && !state.mark) return "done";
  if (chat.asks) return "needs";
  if (state.mark === "new") return "new";
  return state.pinned ? "pinned" : "earlier";
}

export function sections(o: {
  chats: readonly ListedChat[]; marks: Record<string, Record<string, ChatState>>; rooms?: readonly ListedRoom[]; waiting?: readonly Waiting[];
  /** one agent's only (its face was pressed) */
  only?: string | null;
  /** a project's only: its chats by key, and its id for the rooms it started */
  project?: { id: string; chats: ReadonlySet<string> } | null;
  /** the chat on screen stays where it was when it was opened: reading a new one doesn't pull it out from under the pointer */
  hold?: { key: string; section: SectionId } | null;
}): Sections {
  const out: Sections = { needs: [], working: [], new: [], pinned: [], earlier: [], done: [], own: [] };
  for (const chat of o.chats) {
    const key = chatKey(chat.profile, chat.id);
    if (o.only && chat.profile !== o.only) continue;
    if (o.project && !o.project.chats.has(key)) continue;
    const state = o.marks[chat.profile]?.[chat.id] ?? {}, now = sectionOf(chat, state);
    const at = o.hold?.key === key && o.hold.section === "new" && (now === "earlier" || now === "pinned") ? "new" : now;
    out[at].push({ key, at: (chat.lastActivity ?? 0) * 1000, kind: "chat", chat, state });
  }
  if (!o.only) for (const room of o.rooms ?? []) {
    if (o.project && room.origin?.project !== o.project.id) continue;
    out[room.needsYou ? "needs" : room.running ? "working" : "earlier"].push({ key: roomKey(room.id), at: Date.parse(room.last?.at ?? room.updatedAt) || 0, kind: "room", room });
  }
  // (a project's list is its chats; what waits on the owner from anywhere stays on Approvals)
  if (!o.project) for (const w of o.waiting ?? []) if (!o.only || w.profile === o.only) out.needs.push({ key: `w:${w.id}`, at: w.at, kind: "waiting", waiting: w });
  for (const list of Object.values(out)) list.sort((a, b) => b.at - a.at);
  return out;
}

/** What each agent's face says: how many of its chats wait for the owner, and how many have something new. */
export function faceCounts(all: Sections): Record<string, { needs: number; news: number }> {
  const out: Record<string, { needs: number; news: number }> = {};
  const add = (profile: string | null, what: "needs" | "news") => { if (profile) (out[profile] ??= { needs: 0, news: 0 })[what]++; };
  for (const i of all.needs) add(i.kind === "chat" ? i.chat.profile : i.kind === "waiting" ? i.waiting.profile : null, "needs");
  for (const i of all.new) if (i.kind === "chat" && i.state.mark === "new") add(i.chat.profile, "news");
  return out;
}

/** A project's chats, by every id each has had: one that got long goes on under a new id, and the list may know either. */
export const chatsIn = (chats: readonly { project: string; profile: string; session: string; sessions?: string[] }[], project: string) =>
  new Set(chats.filter((c) => c.project === project).flatMap((c) => [c.session, ...(c.sessions ?? [])].map((id) => chatKey(c.profile, id))));
