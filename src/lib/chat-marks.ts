// The Crew list's marks in the browser (server/chat-marks.ts): one ask for every chat that has a mark (needs you,
// working, new reply), is done or is pinned, each agent's counts, and how far each agent's list reaches (`tops`, the
// newest message id when it was read: what "read" means for the list on screen). Asked again only when the notify stream
// says something moved (`crew-chats`, the chat list's `crew-sessions`, a reply this page streamed ending), when that
// stream (re)connects, or when the tab comes back to the front: no timer of its own. Demo mode and an OS without Crew
// have none.
import { useSyncExternalStore } from "react";
import { api, post, ApiError } from "./api.ts";
import { isDemo } from "./demo-mode.ts";
import { has, VIEW_ONLY } from "./instance.ts";

export type Mark = "needs" | "working" | "new";
export type ChatState = { mark?: Mark; done?: true; pinned?: true };
export type AgentCounts = { new: number; needs: number; working: number; unread?: number };
type Marks = { chats: Record<string, Record<string, ChatState>>; agents: Record<string, AgentCounts>; tops: Record<string, number>; away?: string[] };
const EMPTY: Marks = { chats: {}, agents: {}, tops: {} };

let marks: Marks = EMPTY, asked = false, timer: ReturnType<typeof setTimeout> | undefined, gen = 0;
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());
const off = () => isDemo() || !has("crew");

/** An agent whose chats the OS couldn't read at all (`away`) keeps what the list had for it: nobody read them meanwhile. */
export function standing(had: Marks, got: Marks): Marks {
  const out = { ...got, chats: { ...got.chats }, agents: { ...got.agents }, tops: { ...got.tops } };
  for (const p of got.away ?? []) if (had.tops[p] !== undefined) {
    const live = Object.entries(got.chats[p] ?? {}).filter(([, c]) => c.mark === "needs" || c.mark === "working"); // (what the OS knows of itself)
    out.chats[p] = { ...had.chats[p], ...Object.fromEntries(live) }; out.agents[p] = had.agents[p] ?? got.agents[p]; out.tops[p] = had.tops[p];
  }
  return out;
}

/** Ask the server again (a short wait first, so a burst of events is one ask). */
export function refreshMarks(wait = 250) {
  if (off()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    const n = ++gen;
    api<Marks>("/os/api/comms/marks").then((m) => { if (n === gen) { marks = standing(marks, { ...EMPTY, ...m }); changed(); } }).catch(() => {});
  }, wait);
}

function listen() {
  if (asked) return;
  asked = true;
  // notify-hello: the live channel (re)connected, so whatever it missed while it was down is read again
  for (const name of ["crew-chats-live", "crew-sessions-live", "comms-sessions", "notify-hello"]) addEventListener(name, () => refreshMarks());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refreshMarks(); });
  refreshMarks(0);
}

/** Every chat's state, by profile then session, each agent's counts, and how far each agent's list reaches. */
export function useChatMarks(): Marks {
  return useSyncExternalStore((f) => { listen(); subs.add(f); return () => { subs.delete(f); }; }, () => (off() ? EMPTY : marks));
}

// Changed here at once (the server says the same when asked again), then asked again.
function local(profile: string, session: string, fn: (s: ChatState) => ChatState) {
  const cur = marks.chats[profile]?.[session] ?? {};
  marks = { ...marks, chats: { ...marks.chats, [profile]: { ...marks.chats[profile], [session]: fn(cur) } } };
  changed();
}
const url = (profile: string, session: string) => `/os/api/comms/${encodeURIComponent(profile)}/sessions/${encodeURIComponent(session)}/mark`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The server says 503 with `retry` when Hermes' database was busy for a moment: once more, a second later.
async function send<T>(path: string, body: unknown): Promise<T> {
  try { return await post<T>(path, body); }
  catch (e) {
    if (!(e instanceof ApiError) || e.status !== 503 || !e.data?.retry) throw e;
    await wait(1000);
    return post<T>(path, body);
  }
}

/** Read, unread, done or pinned: the same record the phone line keeps. Read and done reach what the list on screen
 *  had. Throws for the caller to say it didn't work. */
export async function markChat(profile: string, session: string, change: { read: boolean } | { done: boolean } | { pinned: boolean }) {
  if (off() || VIEW_ONLY) return;
  const was = marks, upTo = marks.tops[profile];
  const reaching = ("read" in change && change.read) || ("done" in change && change.done);
  if (reaching && upTo === undefined) { refreshMarks(0); throw new Error("The chat list isn't loaded yet. Try again in a moment."); }
  if ("read" in change) local(profile, session, (s) => ({ ...s, mark: change.read ? (s.mark === "new" ? undefined : s.mark) : s.mark ?? "new", ...(change.read ? {} : { done: undefined }) }));
  else if ("done" in change) local(profile, session, (s) => ({ ...s, done: change.done || undefined, mark: change.done && s.mark === "new" ? undefined : s.mark }));
  else local(profile, session, (s) => ({ ...s, pinned: change.pinned || undefined }));
  try { await send(url(profile, session), reaching ? { ...change, upTo } : change); }
  catch (e) { marks = was; changed(); throw e; }
  finally { refreshMarks(); }
}

/** The chat on screen showed everything up to `upTo` (the newest message id it drew). Quiet: nothing is said if it
 *  can't be told. */
export function seen(profile: string, session: string, upTo: number) {
  if (off() || VIEW_ONLY || !(upTo > 0)) return;
  send(url(profile, session), { seen: upTo }).then(() => refreshMarks(), () => {});
}

/** What Read all did: how many chats it read, and the agents it couldn't reach just now (nothing of theirs was marked). */
export type ReadAllResult = { read: number; skipped: { profile: string; name: string }[] };

/** Every unread chat of one agent (or every agent's, with no profile) read, up to what the list on screen had. An agent
 *  the list had nothing from (its chats couldn't be read when it was asked) isn't marked, and comes back in `skipped`. */
export async function readAll(profile?: string): Promise<ReadAllResult> {
  if (off() || VIEW_ONLY) return { read: 0, skipped: [] };
  const tops = marks.tops;
  if (profile && tops[profile] === undefined) { refreshMarks(0); throw new Error("The chat list isn't loaded yet. Try again in a moment."); }
  const r = await send<ReadAllResult>(profile ? `/os/api/comms/${encodeURIComponent(profile)}/read-all` : "/os/api/comms/read-all",
    profile ? { upTo: tops[profile] } : { upTo: tops });
  refreshMarks(0);
  // an agent showing unread chats that the list couldn't read up to: not marked, and said so
  const missed = profile ? [] : Object.entries(marks.agents).filter(([p, c]) => tops[p] === undefined && (c.unread ?? c.new) > 0).map(([p]) => ({ profile: p, name: "" }));
  return { read: r.read, skipped: [...(r.skipped ?? []), ...missed.filter((m) => !r.skipped?.some((s) => s.profile === m.profile))] };
}
