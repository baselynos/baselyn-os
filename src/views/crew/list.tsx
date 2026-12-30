// The Crew page's list of chats on a computer: what waits for the owner first, then what's being worked on, then what's
// new, then the rest by time (src/lib/crew-sections.ts). Every agent's chats and the rooms are in one list; a face in the
// bar narrows it to one agent, and a project's scope to that project. A row is the same ChatRow as everywhere, with a
// face and its newest words, so its menu (pin, done, rename, move) and what it says about a chat are the same too.
import { useEffect, useState, type ReactNode } from "react";
import { Check, KeyRound, ShieldCheck } from "lucide-react";
import { Button, EmptyLine, FoldButton, IconButton, Loading, Portrait, Sec } from "../../components/ui";
import type { Item, SectionId, Sections } from "../../lib/crew-sections";
import { unreadAhead } from "../../lib/chat-ahead";
import { markChat } from "../../lib/chat-marks";
import { lastWords } from "../../lib/last-words";
import { VIEW_ONLY } from "../../lib/instance";
import { toast, useStore } from "../../lib/store";
import { ChatRow, markEverythingRead, markTheseRead } from "../crew-chats";
import { agentId } from "../comms";
import { openRoom } from "../rooms";
import { whenShort } from "../crew-when";

const FIRST: Partial<Record<SectionId, number>> = { needs: 5, new: 6, earlier: 14 };
const MORE = 30;

export function Face({ profile, name, working, ring }: { profile: string; name: string; working?: boolean; ring?: boolean }) {
  return <span className={`crew-face ${working ? "working" : ""} ${ring ? "ring" : ""}`}><Portrait id={agentId(profile)} name={name} /></span>;
}

/** A room's last words come cut short by the server: read like a chat's, and a mark whose other half was cut goes too. */
const roomLine = (text: string) => (lastWords(text).line ?? "").replace(/\*\*|__|`+/g, "");

export function CrewList({ shown, scoped, loaded, error, away, only, nameOf, onOpen, retry, reload }: {
  shown: Sections; /** only one project's chats are listed */ scoped: boolean; loaded: boolean; error: string | null; away: string[]; only: string | null; nameOf: (profile: string) => string;
  /** a row was pressed (the page keeps it in its section while it's on screen) */
  onOpen: (key: string, from: SectionId) => void; retry: () => void; reload: () => void;
}) {
  const { s, d } = useStore();
  const [more, setMore] = useState<Partial<Record<SectionId, number>>>({});
  const [open, setOpen] = useState<Partial<Record<SectionId, boolean>>>({});
  const chatting = s.crewMode === "chat" || s.crewMode === "roster";
  const isOn = (i: Item) => (i.kind === "chat" ? chatting && s.commsProfile === i.chat.profile && s.commsSession === i.chat.id
    : i.kind === "room" ? s.crewMode === "room" && s.crewRoom === i.room.id : false);
  const can = !s.demo && !VIEW_ONLY;
  // the newest ones with something in them are read quietly once the list is up, so they're there at the press (marks nothing read)
  const unread = !can ? "" : [...shown.needs, ...shown.new].flatMap((i) => (i.kind === "chat" && !isOn(i) ? [`${i.chat.profile}/${i.chat.id}`] : [])).slice(0, 3).join("\n");
  useEffect(() => { if (unread) return unreadAhead(unread.split("\n").map((x) => ({ profile: x.slice(0, x.indexOf("/")), session: x.slice(x.indexOf("/") + 1) }))); }, [unread]);

  const row = (i: Item, from: SectionId) => {
    if (i.kind === "waiting") return (
      <button key={i.key} className="row big chat-row asks" onClick={() => d({ type: "crew", mode: "approvals" })} title={i.waiting.title}>
        <Face profile={i.waiting.profile ?? i.waiting.agentId} name={i.waiting.agent} />
        <Two name={i.waiting.title} when={whenShort(i.at)} line={<>{i.waiting.what === "key" ? <KeyRound size={12} aria-hidden /> : <ShieldCheck size={12} aria-hidden />}<span className="ellipsis">{i.waiting.what === "key" ? `${i.waiting.agent} needs a key` : i.waiting.what === "go" ? `${i.waiting.agent} needs your OK` : `${i.waiting.agent} asked you this`}</span></>} />
      </button>
    );
    if (i.kind === "room") return (
      <button key={i.key} data-warm={`room:${i.room.id}`} className={`row big chat-row ${isOn(i) ? "selected" : ""} ${i.room.needsYou ? "asks" : ""}`} aria-current={isOn(i) ? "true" : undefined}
        onClick={() => { onOpen(i.key, from); openRoom(d, i.room.id); }} title={`${i.room.name}: a room with ${i.room.members.map(nameOf).join(", ")}`}>
        <span className={`crew-face pair ${i.room.running ? "working" : ""}`}>{i.room.members.slice(0, 2).map((m) => <Portrait key={m} id={agentId(m)} name={nameOf(m)} />)}</span>
        <Two name={i.room.name} when={i.room.running ? "Working" : whenShort(i.at)} line={<span className="ellipsis">{i.room.last ? `${i.room.last.from}: ${roomLine(i.room.last.text)}` : "Nobody has said anything yet"}</span>} />
      </button>
    );
    const { chat, state } = i, agent = nameOf(chat.profile);
    return (
      <div key={i.key} className="crew-item">
        <ChatRow chat={{ profile: chat.profile, session: chat.id, title: chat.title, source: chat.source }} agent={agent} selected={isOn(i)} title={`${chat.title || "Untitled"} · ${agent}`} onChanged={reload}
          onOpen={() => { onOpen(i.key, from); d({ type: "comms", profile: chat.profile, session: chat.id }); d({ type: "crew", mode: "chat" }); }}
          big={{ face: <Face profile={chat.profile} name={agent} working={state.mark === "working"} />, when: whenShort(i.at), line: chat.line ? `${chat.mine ? "You: " : ""}${chat.line}` : agent }} />
        {/* a question answered some other way (on the phone, in person): put away without opening it */}
        {from === "needs" && can && state.mark !== "needs" && <span className="crew-item-acts">
          <IconButton label={`Mark ${chat.title || "this chat"} done`} title="Mark done" icon={<Check size={14} />}
            onClick={() => void markChat(chat.profile, chat.id, { done: true }).then(() => toast(d, `Marked "${chat.title || "Untitled"}" done`)).catch(() => toast(d, "Couldn't change that chat. Try again in a moment.", true))} />
        </span>}
      </div>
    );
  };

  const section = (id: SectionId, label: string, right?: ReactNode) => {
    const all = shown[id];
    if (!all.length) return null;
    const cut = (FIRST[id] ?? Infinity) + (more[id] ?? 0), first = all.slice(0, cut), rest = all.slice(cut), here = rest.find(isOn);
    return (
      <section className={`crew-sec ${id === "needs" ? "waits" : ""}`} aria-label={label}>
        <Sec label={label} right={right} />
        {[...first, ...(here ? [here] : [])].map((i) => row(i, id))}
        {rest.length > (here ? 1 : 0) && <Button kind="ghost" size="sm" className="crew-more" onClick={() => setMore((m) => ({ ...m, [id]: (m[id] ?? 0) + MORE }))}>Show {Math.min(rest.length, MORE)} More</Button>}
      </section>
    );
  };
  const folded = (id: SectionId, label: string) => {
    const all = shown[id], cut = MORE + (more[id] ?? 0);
    if (!all.length) return null;
    return (
      <section className="crew-sec" aria-label={label}>
        <FoldButton quiet open={!!open[id]} onToggle={(v) => setOpen((o) => ({ ...o, [id]: v }))} label={label} count={all.length} />
        {open[id] && all.slice(0, cut).map((i) => row(i, id))}
        {open[id] && all.length > cut && <Button kind="ghost" size="sm" className="crew-more" onClick={() => setMore((m) => ({ ...m, [id]: (m[id] ?? 0) + MORE }))}>Show {Math.min(all.length - cut, MORE)} More</Button>}
      </section>
    );
  };

  const none = Object.values(shown).every((l) => !l.length);
  // ↑ and ↓ go from row to row, as in any list of chats
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || !(e.target as Element).matches(".chat-row:not(form)")) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("button.chat-row")], next = rows[rows.indexOf(e.target as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) { e.preventDefault(); next.focus(); }
  };
  return (
    <div className="crew-rows" onKeyDown={keys}>
      {section("needs", "Needs You")}
      {section("working", "Working")}
      {section("new", "New", can && <Button kind="ghost" size="sm" onClick={() => void (scoped ? markTheseRead(d, shown.new.flatMap((i) => (i.kind === "chat" && i.state.mark === "new" ? [i.chat] : [])), nameOf) : markEverythingRead(d, only ?? undefined, only ? nameOf(only) : undefined, nameOf))}>Mark All Read</Button>)}
      {section("pinned", "Pinned")}
      {section("earlier", none || shown.needs.length + shown.working.length + shown.new.length + shown.pinned.length ? "Earlier" : "Chats")}
      {folded("done", "Done")}
      {folded("own", "Between Agents")}
      {none && (loaded ? <EmptyLine>{only ? `No chats with ${nameOf(only)} yet.` : "Your chats show up here."}</EmptyLine>
        : error ? <EmptyLine>Your chats didn't load. <Button kind="ghost" size="sm" onClick={retry}>Try Again</Button></EmptyLine> : <Loading />)}
      {loaded && away.length > 0 && <EmptyLine>{away.map(nameOf).join(" and ")} {away.length === 1 ? "isn't" : "aren't"} answering right now, so {away.length === 1 ? "that agent's" : "their"} chats aren't here.</EmptyLine>}
    </div>
  );
}

/** The two lines of a row that isn't a chat (a room, something waiting). */
function Two({ name, when, line }: { name: string; when: string; line: ReactNode }) {
  return (
    <span className="chat-two">
      <span className="chat-one"><span className="ellipsis">{name}</span><span className="chat-when">{when}</span></span>
      <span className="chat-line">{line}</span>
    </span>
  );
}
