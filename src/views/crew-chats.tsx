// One chat in the Crew side panel, wherever it's listed (under its agent, and in Project chats), with its state
// and its right-click menu (a menu like T3 Code's on a thread). At most one word in the row's right-hand slot, in this
// order, in the same small type as the side panel's other counts:
//   Needs OK    the agent stopped in this chat to ask for an OK (a reply the OS is carrying)
//   Working     a reply is under way, wherever it started
//   New         the agent answered since the owner last had the chat on screen (bold title and a dot)
//   Done        put away: quieter, below the others, under "Show N more"
// Beside it, at the row's right edge, one small icon says where the chat lives: the OS's own mark,
// Discord's, Apple's for iMessage, the phone app's, an envelope for email, a robot for agents talking to each other
// (src/components/SourceIcon.tsx), with the plain words on hover. It has a slot of its own, so the icons line up.
// Pinned ones go first, with a pin, and always show. The truth is the server's (server/chat-marks.ts), and read / unread
// / done are the same records the phone line keeps.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pin } from "lucide-react";
import { openMenu, openMenuAt, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { copyLater, copyText } from "../components/ui";
import { api, put, ApiError } from "../lib/api";
import { warmChat } from "../lib/chat-ahead";
import { markChat, readAll, seen, useChatMarks, type AgentCounts, type ChatState } from "../lib/chat-marks";
import { readAllWords } from "../lib/read-all-words";
import { personal } from "../lib/chat-sources";
import { SourceIcon } from "../components/SourceIcon";
import { useProjects } from "../lib/projects";
import { useChannelFiling } from "../lib/channels-data";
import { toast, useStore } from "../lib/store";
import { has, VIEW_ONLY } from "../lib/instance";
import "./crew-chats.css";

export type ChatInfo = { profile: string; session: string; title: string | null; source: string | null };
// Only chats started in the OS can be renamed or moved here (a Discord thread is the gateway's).
const fromHere = (source: string | null) => !source || source === "api_server" || source === "api";

/** The panel's order: pinned first, then the rest as they were (newest first), done ones last. With `all` off, the
 *  first `show` that aren't done, plus whatever is pinned, has a mark or is open. */
export function arrange<T>(list: T[], stateOf: (x: T) => ChatState, isOpen: (x: T) => boolean, all: boolean, show: number) {
  const pinned = list.filter((x) => stateOf(x).pinned), rest = list.filter((x) => !stateOf(x).pinned);
  const live = rest.filter((x) => !stateOf(x).done), done = rest.filter((x) => stateOf(x).done);
  const ordered = [...pinned, ...live, ...done];
  const first = new Set(live.slice(0, show));
  const shown = all ? ordered : ordered.filter((x) => stateOf(x).pinned || stateOf(x).mark || isOpen(x) || first.has(x));
  return { shown, hidden: ordered.length - shown.length, total: ordered.length };
}

const WORDS = { needs: "Needs OK", working: "Working", new: "New", done: "Done" } as const;
/** The state word in a row's right-hand slot, or null. */
export function StateWord({ state, agent, done }: { state: ChatState; agent: string; done: boolean }) {
  if (state.mark === "needs") return <span className="chat-mark cm-needs" title={`${agent} is waiting for your OK in this chat`}>{WORDS.needs}</span>;
  if (state.mark === "working") return <span className="chat-mark cm-working" title={`${agent} is working on a reply`}><span className="dot working" aria-hidden />{WORDS.working}</span>;
  if (state.mark === "new") return <span className="chat-mark cm-new" title={`New reply from ${agent}. Opening the chat marks it read.`}><span className="cm-dot" aria-hidden />{WORDS.new}</span>;
  if (done) return <span className="chat-mark cm-done" title="Marked done. A new reply brings it back.">{WORDS.done}</span>;
  return null;
}

type RowProps = {
  chat: ChatInfo; agent: string; selected: boolean; sub?: boolean;
  /** before the title (a project's dot) */
  lead?: ReactNode;
  /** in the right-hand slot, before the word (a project's dot) */
  extra?: ReactNode;
  /** a word for the slot when there's no state to show (a project's list: which agent) */
  word?: string | null;
  title?: string; onOpen: () => void;
  /** after a rename went through, with the new name */
  onChanged?: (title?: string) => void;
  /** two lines with a face, for the Crew page's list (src/views/crew/list.tsx): the chat's newest words under its name,
   *  and its time where no state has the slot */
  big?: { face: ReactNode; line: ReactNode; when: string };
};
/** A chat row: its state, a right-click (or long-press) menu, and rename in place. */
export function ChatRow({ chat, agent, selected, sub, lead, extra, word, title, onOpen, onChanged, big }: RowProps) {
  const { s, d } = useStore();
  const marks = useChatMarks();
  const { projects, chats: pchats, reload: reloadProjects } = useProjects();
  const fileInChannel = useChannelFiling(chat); // "File in channel…", where this OS has channels
  const [renaming, setRenaming] = useState<string | null>(null);
  const saving = useRef(false);
  const raw = marks.chats[chat.profile]?.[chat.session] ?? {};
  // the chat on screen in a visible tab is being read: a reply landing there is never "new"
  const onScreen = selected && s.crewMode === "chat" && typeof document !== "undefined" && document.visibilityState === "visible";
  const state: ChatState = onScreen && raw.mark === "new" ? { ...raw, mark: undefined } : raw;
  const name = chat.title || "Untitled";
  const project = pchats.find((c) => c.profile === chat.profile && c.session === chat.session)?.project ?? null;
  const can = !s.demo && !VIEW_ONLY;
  const done = !!state.done && !state.mark;

  async function rename(to: string) {
    const next = to.trim();
    setRenaming(null);
    if (!next || next === chat.title || saving.current) return;
    saving.current = true;
    try {
      await api(`/os/api/comms/${encodeURIComponent(chat.profile)}/sessions/${encodeURIComponent(chat.session)}`, { method: "PATCH", json: { title: next } });
      toast(d, `Renamed to "${next}"`);
      onChanged?.(next);
    } catch (e: any) {
      // Hermes keeps titles unique for each agent
      toast(d, /unique|already|exists|in use|taken|duplicate|conflict/i.test(String(e?.message ?? "")) || e?.status === 409
        ? `Another chat with ${agent} already has that name. Pick a different one.` : "Couldn't rename that chat. Try again in a moment.", true);
    } finally { saving.current = false; }
  }
  async function move(to: string | null) {
    try {
      await put(`/os/api/comms/${encodeURIComponent(chat.profile)}/sessions/${encodeURIComponent(chat.session)}/project`, { project: to });
      reloadProjects();
      const p = projects.find((x) => x.id === to);
      toast(d, p ? `Moved to ${p.name}. Its next message carries the project brief.` : "Taken out of the project.");
    } catch { toast(d, "Couldn't move that chat. Try again in a moment.", true); }
  }
  // the server's own words when it says why (a chat that can't be unread, one that's gone); otherwise a plain retry
  const change = (c: Parameters<typeof markChat>[2], done: string) =>
    markChat(chat.profile, chat.session, c).then(() => toast(d, done)).catch((e) =>
      toast(d, e instanceof ApiError && (e.status === 409 || e.status === 404) ? e.message : "Couldn't change that chat. Try again in a moment.", true));
  async function copyMarkdown() {
    const md = api<{ markdown: string; turns: number }>(`/os/api/comms/${encodeURIComponent(chat.profile)}/sessions/${encodeURIComponent(chat.session)}/markdown`);
    md.catch(() => {});
    const ok = await copyLater(md.then((r) => r.markdown)).catch(() => false);
    toast(d, ok ? `Copied the whole chat as Markdown (${(await md.catch(() => ({ turns: 0 }))).turns} messages)` : "Couldn't copy it. Open the chat and copy it from its ⋯ menu instead.", !ok);
  }

  function items(): MenuItem[] {
    const out: MenuItem[] = [
      { label: "Open", onClick: onOpen },
      { label: `New chat with ${agent}`, onClick: () => { d({ type: "comms", profile: chat.profile, session: null }); d({ type: "crew", mode: "chat" }); d({ type: "view", view: "agents" }); } },
    ];
    if (can) {
      out.push("sep", state.pinned ? { label: "Unpin", onClick: () => change({ pinned: false }, `Unpinned "${name}"`) }
        : { label: "Pin to top", onClick: () => change({ pinned: true }, `Pinned "${name}" to the top`) });
      if (raw.mark === "new") out.push({ label: "Mark read", onClick: () => change({ read: true }, `Marked "${name}" read`) });
      else if (personal(chat.source)) out.push({ label: "Mark unread", onClick: () => change({ read: false }, `Marked "${name}" unread`) });
      out.push(state.done ? { label: "Not done", onClick: () => change({ done: false }, `"${name}" is back with the others`) }
        : { label: "Mark done", hint: "puts it away", onClick: () => change({ done: true }, `Marked "${name}" done`) });
    }
    if (can && fromHere(chat.source)) {
      out.push("sep", { label: "Rename…", onClick: () => setRenaming(chat.title ?? "") });
      if (has("projects") && projects.length) {
        out.push({ label: "Move to project…", onClick: () => {
          const items = projects.filter((p) => p.status !== "done" || p.id === project)
            .map((p) => ({ label: p.name, on: p.id === project, onClick: () => { if (p.id !== project) void move(p.id); } }));
          if (rowRef.current?.isConnected) openMenuFrom(rowRef.current, items, "Move to project");
          else openMenuAt(40, 42, items, "Move to project");
        } });
        if (project) out.push({ label: "Remove from project", onClick: () => void move(null) });
      }
    }
    // any chat a person is in can sit in a channel (a Discord thread too): the card there opens it in Crew
    if (can && fileInChannel) out.push(...(fromHere(chat.source) ? [] : ["sep" as const]), fileInChannel(rowRef.current));
    out.push("sep", { label: "Copy as Markdown", hint: "the whole chat", onClick: () => void copyMarkdown() },
      { label: "Copy title", onClick: () => void copyText(name).then((ok) => toast(d, ok ? "Title copied" : "Couldn't copy the title", !ok)) });
    return out;
  }

  const rowRef = useRef<HTMLButtonElement | HTMLFormElement | null>(null);
  const cls = `row ${big ? "big " : ""}${sub ? "sub " : ""}chat-row ${selected ? "selected " : ""}${state.mark === "new" ? "unread " : ""}${state.mark === "needs" ? "asks " : ""}${done ? "done" : ""}`;
  if (renaming !== null) return (
    <form ref={(el) => { rowRef.current = el; }} className={cls} onSubmit={(e) => { e.preventDefault(); void rename(renaming); }}>
      <input className="input chat-rename" autoFocus value={renaming} maxLength={120} aria-label="Chat name" onChange={(e) => setRenaming(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setRenaming(null); } }} onBlur={() => setRenaming(null)} onFocus={(e) => e.currentTarget.select()} />
    </form>
  );
  const stateWord = <StateWord state={state} agent={agent} done={done} />;
  const showsState = !!state.mark || done;
  // the tooltip: the name, and pinned (the icon says where it lives on its own hover)
  const why = [title ?? name, state.pinned ? "pinned" : null].filter(Boolean).join(" · ");
  if (big) return (
    <button ref={(el) => { rowRef.current = el; }} data-warm={warmChat(chat.profile, chat.session)} className={cls} aria-current={selected ? "true" : undefined} onClick={onOpen} title={why} data-ctx=""
      onContextMenu={(e) => openMenu(e, items(), name)}>
      {big.face}
      <span className="chat-two">
        <span className="chat-one">
          {state.mark === "new" && <span className="chat-mark cm-new"><span className="cm-dot" aria-hidden /><span className="sr-only">New reply from {agent}</span></span>}
          {lead}
          <span className="ellipsis">{name}</span>
          {state.pinned && <Pin size={12} className="chat-pin" aria-label="Pinned" />}
          {state.mark === "needs" || state.mark === "working" ? stateWord : <span className="chat-when">{big.when}</span>}
        </span>
        <span className="chat-line">
          <span className="ellipsis">{big.line}</span>
          {!fromHere(chat.source) && <SourceIcon source={chat.source} className="chat-src" />}
        </span>
      </span>
    </button>
  );
  return (
    <button ref={(el) => { rowRef.current = el; }} data-warm={warmChat(chat.profile, chat.session)} className={cls} onClick={onOpen} title={why} data-ctx=""
      onContextMenu={(e) => openMenu(e, items(), name)}>
      {lead}
      <span className="ellipsis">{name}</span>
      <span className="chat-side">
        {state.pinned && <Pin size={12} className="chat-pin" aria-label="Pinned" />}
        {extra}
        {showsState ? stateWord : word ? <span className="chat-word">{word}</span> : null}
        <SourceIcon source={chat.source} className="chat-src" />
      </span>
    </button>
  );
}

type Shown = { mid?: unknown; mids?: unknown[]; role?: string; pending?: boolean; failed?: boolean };
/** The newest Hermes message id among the messages drawn, and whether the last one is a reply that finished on this
 *  page but whose saved id isn't known yet (it streamed here). A failure line is this page's own: Hermes never saves
 *  it, so there's no id to wait for. */
export function newestShown(msgs: Shown[]) {
  let upTo = 0;
  for (const m of msgs) for (const id of [m.mid, ...(m.mids ?? [])]) if (typeof id === "number" && id > upTo) upTo = id;
  const last = msgs.at(-1);
  return { upTo, unsaved: !!last && last.role === "assistant" && !last.pending && !last.failed && typeof last.mid !== "number" };
}

/** While a chat is on screen in a visible tab and its messages have loaded, the server is told the newest one drawn:
 *  on opening it, when more are drawn, and when the tab comes back to the front. Never while it's loading, couldn't
 *  load, or the tab is hidden. Only ids React has put on the screen are told (this runs after the render that drew
 *  them, and looks at the tab again at that moment). A reply that streamed in here has no id until Hermes saves it:
 *  `refetch` asks for the saved ids of the rows on screen (a few tries, a few seconds apart; it never replaces what's
 *  on screen, src/lib/chat-extras.ts bindSaved), and once a row has its id, it's told like any other. */
export function useSeenOnScreen(profile: string, session: string | null, demo: boolean, msgs: Shown[], ready: boolean, refetch?: () => void) {
  const { upTo, unsaved } = useMemo(() => newestShown(msgs), [msgs]);
  const again = useRef(refetch);
  again.current = refetch;
  useEffect(() => {
    if (!session || demo || VIEW_ONLY || !ready) return;
    let t: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const go = () => {
      if (document.visibilityState !== "visible") return;
      seen(profile, session, upTo); // what this render drew, nothing it didn't
      if (unsaved && again.current && tries++ < 5) { again.current(); t = setTimeout(go, 3000); }
    };
    const tell = () => { clearTimeout(t); t = setTimeout(go, 800); };
    const back = () => { if (document.visibilityState === "visible") tell(); };
    tell();
    document.addEventListener("visibilitychange", back);
    return () => { clearTimeout(t); document.removeEventListener("visibilitychange", back); };
  }, [profile, session, demo, ready, upTo, unsaved]);
}

// ── an agent's row in the Crew panel ─────────────────────
type AgentLike = { name: string; status: string; currentTask: string | null; blocked: string[]; activeSessions: number };
/** Why the agent's status word says what it says, in plain words (the roster knows; server/fleet-roster.ts). */
export function statusWhy(a: AgentLike) {
  const n = a.blocked.length;
  switch (a.status) {
    case "working": return a.currentTask ? `Working now: ${a.currentTask}` : `${a.name} is working on something right now.`;
    case "waiting": return `${a.name} is waiting for an OK or an answer from you.`;
    case "blocked": return `${a.name} has ${n === 1 ? "a task" : `${n} tasks`} that can't move yet. Nothing is running right now.`;
    case "offline": return `${a.name} isn't answering. The agent may be restarting.`;
    case "error": return `Something went wrong reading what ${a.name} is doing.`;
    default: return `${a.name} is idle: nothing running right now.`;
  }
}

/** The words at the right of an agent's row: "N needs OK" in place of the status word when chats wait on the owner,
 *  otherwise "N new" (chats with a new reply) beside it. */
export function AgentRowCounts({ profile, name, status, why }: { profile: string; name: string; status: string; why: string }) {
  const counts: AgentCounts | undefined = useChatMarks().agents[profile];
  if (counts?.needs) {
    const say = `${counts.needs} ${counts.needs === 1 ? "chat needs" : "chats need"} your OK`;
    return <span className="count must chat-needs-count" title={`${name}: ${say}\n${why}`}>{counts.needs} needs OK</span>;
  }
  return (
    <>
      {!!counts?.new && <span className="count chat-new-count" title={`${name}: ${counts.new} ${counts.new === 1 ? "chat" : "chats"} with a new reply`}>{counts.new} new</span>}
      <span className="count" title={why}>{status}</span>
    </>
  );
}

/** Every agent's new replies, read. Says how many, plainly. */
export async function markEverythingRead(d: Parameters<typeof toast>[0], profile?: string, name?: string, nameOf: (profile: string) => string = (p) => p) {
  try {
    const r = await readAll(profile);
    const skipped = r.skipped.map((s) => s.name || nameOf(s.profile));
    toast(d, readAllWords(r.read, skipped, name), skipped.length > 0);
  } catch (e) { toast(d, e instanceof Error && /isn't loaded yet/.test(e.message) ? e.message : "Couldn't mark them read. Try again in a moment.", true); }
}

/** Only these chats read (a project's, while its list is the one on screen). */
export async function markTheseRead(d: Parameters<typeof toast>[0], chats: { profile: string; id: string }[], nameOf: (profile: string) => string) {
  const missed = new Set<string>();
  let read = 0;
  for (const c of chats) try { await markChat(c.profile, c.id, { read: true }); read++; } catch { missed.add(nameOf(c.profile)); }
  toast(d, readAllWords(read, [...missed]), missed.size > 0);
}

/** How many chats have an unread reply (whatever mark they show), across every agent. */
export const useUnreadTotal = () => Object.values(useChatMarks().agents).reduce((n, c) => n + (c.unread ?? c.new), 0);
/** One agent's chats with an unread reply. */
export const useUnreadOf = () => { const a = useChatMarks().agents; return (profile: string) => a[profile]?.unread ?? a[profile]?.new ?? 0; };
