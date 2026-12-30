// Crew → Rooms: group conversations between the owner and any set of members (engine: server/rooms.ts): Hermes agents,
// Claude and Codex signed in on this computer (each on the model the owner picks for the room), and AIs connected in
// Settings → Connect an AI. A room can deliberate: everyone but the lead gives a take, then the lead writes one plan,
// shown as a Plan card with every take folded underneath.
// Each room is its own page (keyed by id): what's typed in one room's box stays with that room while another is open
// (drafts, below), and an answer that comes back for a room's older state (a poll sent before a change) is dropped.
import { Fragment, useEffect, useRef, useState } from "react";
import { ArrowUp, AtSign, ChevronRight, MessagesSquare, Plus, Scale, Square, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../lib/secret-line";
import { keyIn } from "../lib/secret-shape";
import { useKeyStop } from "../components/KeyGuard";
import { api, post } from "../lib/api";
import { ask, last, open } from "../lib/answers";
import { roomUrl } from "../lib/chat-ahead";
import { onDemoChange } from "../lib/demo-mode";
import { Button, Empty, IconButton, Field, Loading, Markdown, Menu, PageHead, Popover, ToolHead } from "../components/ui";
import { type MenuItem } from "../components/ContextMenu";
import { when } from "./crew-when";
import { confirmBox } from "../components/Dialog";
import { LogoLoader } from "../components/Logo";
import { agentId, RichText } from "./comms";
import { OpenedFind } from "../components/FindBar";
import { ComposerExpandToggle, JumpToLatest, useChatFloat, useComposerGrow } from "../components/ChatFloat";
import { OWNER, stock } from "../lib/instance";
import { isPhone } from "../lib/viewport";
import { KIND_LABEL, MemberFace, MemberPicker, ModeSeg, ModelBadge, ModelPick, type MemberInfo, type RosterMember } from "./room-members";
import "./rooms.css";

export { agentId };
type Dispatch = ReturnType<typeof useStore>["d"];
/** Open a room (or Start a room, "new"); on a phone the side panel, which covers the page there, closes. */
export function openRoom(d: Dispatch, id: string) {
  d({ type: "crewRoom", id });
  if (isPhone()) d({ type: "side", open: false });
}
/** Open a Crew chat (a room's "Open the chat"); on a phone the side panel closes. */
function openChat(d: Dispatch, profile: string, session: string) {
  d({ type: "comms", profile, session }); d({ type: "crew", mode: "chat" }); d({ type: "view", view: "agents" });
  if (isPhone()) d({ type: "side", open: false });
}
type Mode = "chat" | "deliberate";
type Origin = { profile: string; session: string; title: string | null; project: string | null; path?: string | null; turns: number; agent: string };
export type RoomSummary = { id: string; name: string; members: string[]; lead: string | null; updatedAt: string; running: boolean; needsYou: boolean; mode?: Mode; origin?: Origin | null; last: { from: string; text: string; at: string } | null };
type Msg = { id: string; at: string; from: string; text: string; kind: "message" | "pass" | "system"; round?: number; name?: string; via?: MemberInfo["kind"]; model?: string; ms?: number; delib?: string; role?: "take" | "plan" | "ask" };
// what's typed in each room's box and not sent yet, by room id (kept while the OS is open; demo mode starts clean)
const drafts = new Map<string, string>();
onDemoChange(() => drafts.clear());
/** A turn held for the owner's OK (server/rooms.ts Hold): a Hermes agent, which has tools on this computer, would next read
 *  what an AI outside this OS (Settings → Connect an AI) wrote. `upto`: how far into the room the OK reaches. */
type Pending = { member: string; name: string; kind: "chat-reply" | "deliberate-take" | "deliberate-plan"; upto: number; at: string; from: string[] };
type Room = RoomSummary & { messages: Msg[]; speaking: string | null; speakingSince: string | null; queue: string[]; memberNames: Record<string, string>; memberInfo?: Record<string, MemberInfo>; models?: Record<string, string>; pending?: Pending | null };

// One shared poll of the room list (side panel), faster while any room is working.
let listeners = new Set<() => void>();
let cache: { rooms: RoomSummary[]; roster: RosterMember[] } = { rooms: [], roster: [] };
onDemoChange(() => { cache = { rooms: [], roster: [] }; }); // never one mode's rooms on the other's first frame
let timer: ReturnType<typeof setTimeout> | null = null;
async function refreshList() {
  try {
    const got = await api<{ rooms: RoomSummary[]; roster: (RosterMember | { id: string; name: string })[] }>("/os/api/rooms");
    cache = { rooms: got.rooms, roster: got.roster.map((m) => ({ kind: "agent", note: "", ...m }) as RosterMember) }; // (a roster from before 12-07 had no kinds)
  } catch {}
  listeners.forEach((f) => f());
  if (timer) clearTimeout(timer);
  if (listeners.size) timer = setTimeout(refreshList, cache.rooms.some((r) => r.running) ? 3000 : 12000);
}
export function useRooms() {
  const [, set] = useState(0);
  useEffect(() => {
    const f = () => set((n) => n + 1);
    listeners.add(f);
    if (listeners.size === 1) refreshList();
    return () => { listeners.delete(f); if (!listeners.size && timer) { clearTimeout(timer); timer = null; } };
  }, []);
  return { ...cache, reload: refreshList };
}

// Crew side panel: the room rows (the section heading and its + live in AgentsSide).
export function RoomsList() {
  const { s, d } = useStore();
  const { rooms } = useRooms();
  return (
    <>
      {rooms.map((r) => (
        <button key={r.id} data-warm={`room:${r.id}`} className={`row ${s.crewMode === "room" && s.crewRoom === r.id ? "selected" : ""}`} onClick={() => openRoom(d, r.id)} title={r.last ? `${r.last.from}: ${r.last.text}` : r.name}>
          <span className={`dot ${r.running ? "working" : r.needsYou ? "blocked" : "offline"}`} />
          <span className="ellipsis">{r.name}</span>
          {r.needsYou ? <span className="count must">Needs you</span> : <span className="count">{r.members.length}</span>}
        </button>
      ))}
      {!rooms.length && <button className="row dim" onClick={() => openRoom(d, "new")}><Plus size={12} /> <span>Start a room</span></button>}
    </>
  );
}

function NewRoom() {
  const { d } = useStore();
  const { roster, reload } = useRooms();
  const [pick, setPick] = useState<string[]>([]);
  const [models, setModels] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [lead, setLead] = useState<string>("");
  const [mode, setMode] = useState<Mode>("chat");
  const toggle = (id: string) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const create = async () => {
    try {
      const r = await post<Room>("/os/api/rooms", { name, members: pick, lead: lead || null, models, mode });
      await reload();
      openRoom(d, r.id);
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <div className="page">
      <PageHead title="New Room"
        help={`Agents and AIs in one chat with you. @mention whoever should answer; they can hand work to each other with @Name and flag you with @${OWNER.replace(/\s+/g, "")}.`} />
      {!roster.length && <Empty title="No One to Add Yet">{stock("No agent is reachable right now. Sign in Claude or Codex, or connect an AI, in Settings.", "No agent is reachable right now. Sign in Claude or Codex, or connect an AI, in Settings.")}</Empty>}
      {roster.length > 0 && <>
        <MemberPicker roster={roster} picked={pick} onToggle={toggle} models={models} onModel={(id, v) => setModels((m) => ({ ...m, [id]: v }))} />
        <div className="room-new">
          <ModeSeg value={mode} onChange={setMode} />
          <Field label="Name"><input className="input" value={name} placeholder="Named after its members" onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Lead" hint={mode === "deliberate" ? "Reads every take and writes the plan." : "Answers when you don't @mention anyone, and hands work out."}>
            <select className="select" value={lead} onChange={(e) => setLead(e.target.value)}>
              <option value="">{mode === "deliberate" ? "The first member" : "No lead: everyone answers"}</option>
              {roster.filter((m) => pick.includes(m.id)).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </Field>
          <Button kind="primary" className="room-create" disabled={!pick.length} onClick={create}>Create room</Button>
        </div>
      </>}
    </div>
  );
}

function elapsedSince(iso: string | null) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - +new Date(iso)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
const took = (ms?: number) => {
  if (!ms && ms !== 0) return "";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};

// a room's lines in order, a deliberation's lines kept together (its question, takes, plan) so it draws as one card
type Block = { kind: "msg"; m: Msg } | { kind: "delib"; id: string; ask: Msg | null; lines: Msg[] };
function blocks(messages: Msg[]): Block[] {
  const out: Block[] = [];
  const at = new Map<string, Extract<Block, { kind: "delib" }>>();
  for (const m of messages) {
    if (!m.delib) { out.push({ kind: "msg", m }); continue; }
    let b = at.get(m.delib);
    if (!b) { b = { kind: "delib", id: m.delib, ask: null, lines: [] }; at.set(m.delib, b); out.push(b); }
    if (m.role === "ask") b.ask = m; else b.lines.push(m);
  }
  return out;
}

function RoomView({ id }: { id: string }) {
  const { d } = useStore();
  const { roster, reload } = useRooms();
  const [room, setRoomState] = useState<Room | null>(() => last<Room>(roomUrl(id)));
  const [err, setErr] = useState<string | null>(null);
  const [text, setTextState] = useState(() => drafts.get(id) ?? "");
  const setText = (v: string | ((t: string) => string)) => setTextState((cur) => {
    const next = typeof v === "function" ? v(cur) : v;
    if (next && !holdsSecretLine(next) && !keyIn(next)) drafts.set(id, next); else drafts.delete(id); // (a /secret line: never kept)
    return next;
  });
  // every read and every change of the room is numbered: an answer older than the newest one sent is never shown
  // (a slow poll that comes back after a Send, a Stop or a change would put the room back as it was)
  // (and no poll is sent while a change is on its way: the change's own answer is the room as it now is)
  const seq = useRef(0), changing = useRef(0);
  const act = async (call: () => Promise<Room>) => {
    const n = ++seq.current;
    changing.current++;
    try { const r = await call(); if (n === seq.current) setRoomState(r); return r; } finally { changing.current--; }
  };
  const [who, setWho] = useState<HTMLElement | null>(null); // the member list, from the faces in the header
  const [editName, setEditName] = useState<string | null>(null);
  const [delib, setDelib] = useState<boolean | null>(null); // the Deliberate toggle; null = the room's own mode
  const [answering, setAnswering] = useState<"approve" | "dismiss" | null>(null); // the handoff banner's answer, on its way
  const [, tick] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const findRoot = useRef<HTMLDivElement>(null); // what Search's find bar looks through
  const box = useRef<HTMLTextAreaElement>(null);
  const floatBox = useRef<HTMLDivElement>(null);

  const load = (first = false) => { if (changing.current) return; const n = ++seq.current; return (first ? open : ask)<Room>(roomUrl(id)).then((r) => { if (n === seq.current) { setRoomState(r); setErr(null); } }).catch((e) => { if (n === seq.current) setErr(e.message); }); };
  useEffect(() => { load(true); return () => { seq.current++; }; }, [id]);
  useEffect(() => {
    const t = setInterval(() => { load(); tick((n) => n + 1); }, room?.running ? 2000 : 8000);
    return () => clearInterval(t);
  }, [id, room?.running]);
  // the box floats over the end of the room (components/ChatFloat.tsx): the end is followed while the reader is at it
  // (a room's messages arrive whole, never streamed: its count, its newest and who's speaking say what changed; the
  // room object itself is new on every poll. Not ready while the error screen stands in for the room)
  const newest = room?.messages[room.messages.length - 1];
  const float = useChatFloat(scroller, floatBox, id, `${room?.messages.length ?? 0}:${newest?.id ?? ""}:${newest?.text.length ?? 0}:${room?.speaking ?? ""}:${room?.needsYou ?? false}`, !!room && !err);
  const grow = useComposerGrow(box, text);
  const keyStop = useKeyStop(d);

  if (err) return <div className="page"><div className="banner alert">Couldn't open this room: {err} <Button size="sm" onClick={() => void load()}>Try again</Button></div></div>;
  if (!room) return <div className="page"><Loading label="Opening the room…" /></div>;
  const names = room.memberNames;
  const info = (x: string): MemberInfo => room.memberInfo?.[x] ?? { kind: (roster.find((m) => m.id === x)?.kind ?? "agent"), name: names[x] ?? x, model: null };
  const nm = (x: string, said?: string) => (x === "bruce" ? OWNER : said ?? names[x] ?? roster.find((m) => m.id === x)?.name ?? x);
  const kindOf = (x: string) => info(x).kind;
  const tag = (x: string) => nm(x).replace(/\s+/g, "");
  const deliberate = delib ?? room.mode === "deliberate";
  const lead = room.lead && room.members.includes(room.lead) ? room.lead : room.members[0];

  const patch = async (body: object) => { try { await act(() => api<Room>(`/os/api/rooms/${id}`, { method: "PATCH", json: body })); reload(); } catch (e: any) { toast(d, e.message, true); } };
  const send = async () => {
    const t = text.trim();
    if (!t || room.running) return;
    if (holdsSecretLine(t)) return toast(d, SECRET_NOT_CHAT, true); // (never sent, and the box keeps it for you to take out)
    if (keyStop(t, id)) return;
    setText("");
    float.toEnd();
    // deliberate is always said (true or false), so the toggle as shown is what happens
    try { await act(() => post<Room>(`/os/api/rooms/${id}/messages`, { text: t, deliberate })); reload(); } catch (e: any) { setText(t); toast(d, e.message, true); }
  };
  const stop = async () => {
    try { await act(() => post<Room>(`/os/api/rooms/${id}/stop`, {})); reload(); }
    catch (e: any) { toast(d, `Stop didn't go through: ${e.message} Press Stop again.`, true); }
  };
  const archive = async () => {
    if (!await confirmBox({ title: `Mark "${room.name}" done?`, body: "It leaves your rooms list. Nothing said in it is deleted.", yes: "Mark done" })) return;
    try { await api(`/os/api/rooms/${id}`, { method: "DELETE" }); await reload(); d({ type: "crew", mode: "roster" }); } catch (e: any) { toast(d, e.message, true); }
  };
  // the handoff banner: let the agent read the outside AI's words and take its turn, or go on without that turn. The OK
  // names how far into the room it reaches (upto): an answer to a hold that's already gone is refused, not applied later
  const answer = async (how: "approve" | "dismiss") => {
    const p = room.pending;
    if (!p || answering) return;
    setAnswering(how);
    try { await act(() => post<Room>(`/os/api/rooms/${id}/handoff/${how}`, { upto: p.upto })); reload(); if (how === "approve") float.toEnd(); }
    catch (e: any) { toast(d, e.message, true); load(); }
    finally { setAnswering(null); }
  };
  const insert = (t: string) => { setText((v) => (v && !v.endsWith(" ") ? v + " " : v) + t + " "); box.current?.focus(); };
  // who can still join: no one once the room holds eight (server/rooms.ts MAX_MEMBERS)
  const notIn = room.members.length >= 8 ? [] : roster.filter((m) => !room.members.includes(m.id));
  const helperOf = (x: string) => roster.find((m) => m.id === x && m.kind === "helper");
  const lastMsg = [...room.messages].reverse().find((m) => m.kind === "message");
  const planWaiting = room.needsYou && lastMsg?.role === "plan";
  const handoff = room.pending && !room.running && room.members.includes(room.pending.member) ? room.pending : null;

  const head = (m: Msg, extra?: React.ReactNode) => (
    <div className="room-msg-head" data-nofind>
      {m.from !== "bruce" && <><MemberFace id={m.from} name={nm(m.from, m.name)} kind={m.via ?? kindOf(m.from)} /><span className="room-who">{nm(m.from, m.name)}</span></>}
      {extra}
      <span className="room-when" title={[m.model, m.ms !== undefined && `took ${took(m.ms)}`, m.round && m.round > 1 && `round ${m.round}`].filter(Boolean).join(" · ") || undefined}>{when(m.at)}</span>
    </div>
  );
  const body = (m: Msg) => <div className="room-body">{m.from === "bruce" ? <Markdown source={m.text} /> : <RichText text={m.text} from={`room:${id}`} />}</div>;
  const plain = (m: Msg) => m.kind === "system" ? <div key={m.id} className="room-sys">{m.text}</div>
    : m.kind === "pass" ? <div key={m.id} className="room-sys">{nm(m.from, m.name)} passed</div>
    : <div key={m.id} className={`room-msg ${m.from === "bruce" ? "me" : ""}`}>{head(m)}{body(m)}</div>;
  const others = room.members.map((m) => nm(m));
  const said = others.length > 1 ? `${others.slice(0, -1).join(", ")} and ${others[others.length - 1]}` : others[0] ?? "";
  const more: MenuItem[] = [
    { label: "Members…", onClick: () => setWho(document.querySelector<HTMLElement>(".room-top .room-faces")) },
    { label: "Rename…", onClick: () => setEditName(room.name) },
    "sep",
    { label: "Mark done", note: "It leaves the list", onClick: archive },
  ];

  return (
    <div className="studio chat-float-host" style={{ position: "relative" }}>
      <ToolHead className="room-top" lead={
          <button type="button" className="room-faces" aria-haspopup="dialog" aria-expanded={!!who} aria-label={`Members: ${others.join(", ")}`} title="Who's in this room" onClick={(e) => setWho(who ? null : e.currentTarget)}>
            {room.members.slice(0, 4).map((m) => <MemberFace key={m} id={m} name={nm(m)} kind={kindOf(m)} working={room.speaking === m} />)}
            {room.members.length > 4 && <span className="room-more">+{room.members.length - 4}</span>}
          </button>}
        title={editName === null
          ? <button className="room-name" title="Rename" onClick={() => setEditName(room.name)}>{room.name}</button>
          : <input className="input" autoFocus aria-label="Room name" value={editName} onChange={(e) => setEditName(e.target.value)}
              onBlur={() => { if (editName.trim() && editName !== room.name) patch({ name: editName }); setEditName(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditName(null); }} />}
        sub={<>
          <span className="ellipsis">{said}</span>
          {room.origin && <button type="button" className="room-origin" title={`Open that chat${room.origin.title ? ` (“${room.origin.title}”)` : ""}: ${room.origin.turns} message${room.origin.turns === 1 ? "" : "s"} came from it`}
            onClick={() => openChat(d, room.origin!.profile, room.origin!.session)}><MessagesSquare size={12} aria-hidden /> <span className="ellipsis">From your chat with {room.origin.agent}</span></button>}
        </>}>
        {room.running && <Button className="room-stop" onClick={stop} icon={<Square size={12} />}>Stop</Button>}
        <Menu label="More for this room" align="end" className="room-menu" items={more} />
      </ToolHead>
      {who && (
        <Popover anchor={who} onClose={() => setWho(null)} label="Members" width={360} focus className="room-people">
          <div className="room-people-head">Members</div>
          {room.members.map((m) => {
            const i = info(m), helper = i.kind === "helper" && !room.running ? helperOf(m) : undefined, leads = room.lead === m;
            const line = i.gone ? "No longer here" : [i.kind !== "agent" && KIND_LABEL[i.kind], !helper && i.model].filter(Boolean).join(" · ");
            return (
              <div key={m} className={`list-row room-person ${i.gone ? "gone" : ""}`}>
                <MemberFace id={m} name={nm(m)} kind={i.kind} />
                <div className="list-row-main">
                  <div className="list-row-title">{nm(m)}</div>
                  {line && <div className="list-row-meta">{line}</div>}
                  {helper && <ModelPick member={helper} value={room.models?.[m] ?? ""} onChange={(v) => patch({ models: { [m]: v } })} compact />}
                </div>
                <Button size="sm" kind="ghost" className="room-lead-btn" pressed={leads} disabled={room.running} title={room.running ? "Change the lead once the room is done" : leads ? "Take the lead away" : "Answers when you don't @mention anyone, and writes the plan"}
                  onClick={() => patch({ lead: leads ? null : m })}>{leads ? "Lead" : "Make lead"}</Button>
                {room.members.length > 1 && <IconButton label={`Remove ${nm(m)}`} icon={<X size={14} />} disabled={room.running} onClick={() => patch({ members: room.members.filter((x) => x !== m) })} />}
              </div>
            );
          })}
          {notIn.length > 0 && !room.running && (
            <select className="select room-add" aria-label="Add a member" value="" onChange={(e) => { if (e.target.value) patch({ members: [...room.members, e.target.value] }); }}>
              <option value="">Add someone…</option>
              {(["agent", "helper", "connector"] as const).map((k) => notIn.some((m) => m.kind === k) && (
                <optgroup key={k} label={KIND_LABEL[k]}>{notIn.filter((m) => m.kind === k).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>
              ))}
            </select>
          )}
        </Popover>
      )}
      <OpenedFind target={`room:${id}`} root={findRoot} scroller={scroller} version={room.messages.length} />
      <div className="studio-grid" ref={scroller}>
        <div className="room-log" ref={findRoot} data-media-scope>
          {blocks(room.messages).map((b) => b.kind === "msg" ? plain(b.m) : (
            <Fragment key={`d-${b.id}`}>
              {b.ask && <div className="room-msg me">{head(b.ask, <span className="room-ask-tag">Asked everyone to weigh in</span>)}{body(b.ask)}</div>}
              <Deliberation lines={b.lines} nm={nm} head={head} body={body} running={room.running && !b.lines.some((m) => m.role === "plan") && b.id === [...room.messages].reverse().find((m) => m.delib)?.delib} speaking={room.speaking} />
            </Fragment>
          ))}
          {room.running && room.speaking && (
            <div className="room-working" role="status">
              <LogoLoader size={22} title="Working" />
              <span>{nm(room.speaking)} {lastDelibRunning(room) ? (room.speaking === lead && room.queue.length === 0 ? "is writing the plan…" : "is giving a take…") : "is working…"} {elapsedSince(room.speakingSince)}</span>
              {room.queue.length > 0 && <span className="dim">then {room.queue.map((x) => nm(x)).join(", ")}</span>}
            </div>
          )}
          {handoff && <Handoff p={handoff} busy={answering} onGo={() => answer("approve")} onSkip={() => answer("dismiss")} />}
          {room.needsYou && !room.running && !handoff && <div className={`room-needs ${planWaiting ? "plan" : ""}`} role="status"><i className={`need-dot ${planWaiting ? "signal" : "alert"}`} aria-hidden />{planWaiting ? "The plan is ready for you. Reply to go ahead, change it, or ask for another round." : "They're waiting for you. Reply to keep the room moving."}</div>}
        </div>
      </div>
      <div className="composer chat-float room-composer" ref={floatBox}>
        <div className="composer-box" data-expand={grow.dataExpand}>
          <ComposerExpandToggle mode={grow.mode} tall={grow.tall} onToggle={grow.toggle} />
          <textarea ref={box} data-draft="" rows={2} value={text} onChange={(e) => setText(e.target.value)} disabled={room.running} aria-label="Message the room"
            placeholder={room.running ? "The room is working. Wait, or press Stop." : deliberate ? "What should they think through?" : `Message the room (${room.lead ? `${nm(room.lead)} answers` : "everyone answers"} unless you @mention someone)`}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) send(); } }} />
          <div className="composer-bar">
            <Button size="sm" className="room-delib-toggle" pressed={deliberate} onClick={() => setDelib(!deliberate)} icon={<Scale size={13} />}
              title="Deliberate: everyone but the lead gives a take, one after another, then the lead writes one plan for you to OK">Deliberate</Button>
            {!deliberate && <Menu label="Mention someone" icon={<AtSign size={14} />} prefer="above" items={[
              { label: "Everyone", onClick: () => insert("@all") },
              ...room.members.map((m) => ({ label: nm(m), onClick: () => insert(`@${tag(m)}`) })),
            ]} />}
            <span className="grow" />
            <span className="room-limits">{deliberate ? `${Math.max(0, room.members.length - 1)} take${room.members.length === 2 ? "" : "s"}, then ${nm(lead)}'s plan` : "Up to 3 rounds, 10 replies"}</span>
            <Button kind="primary" disabled={!text.trim() || room.running} onClick={send}>Send <ArrowUp size={13} /></Button>
          </div>
        </div>
      </div>
      <JumpToLatest float={float} />
    </div>
  );
}
/** The owner's OK before a Hermes agent reads what an AI outside this OS wrote: who wrote it, why it waits (the agent has
 *  tools here), and the two answers. Calm, like a plan that's ready (signal, never alert red): nothing is wrong, the room
 *  is waiting on a decision. Trusted-only rooms never see it. */
const HANDOFF_GO = { "chat-reply": "reply", "deliberate-take": "give a take", "deliberate-plan": "write the plan" } as const;
const HANDOFF_SKIP = {
  "chat-reply": "Skip and the others go on without it.",
  "deliberate-take": "Skip and the others go on without that take.",
  "deliberate-plan": "Skip and no plan is written this time.",
} as const;
function Handoff({ p, busy, onGo, onSkip }: { p: Pending; busy: "approve" | "dismiss" | null; onGo: () => void; onSkip: () => void }) {
  const who = p.from.length > 1 ? `${p.from.slice(0, -1).join(", ")} and ${p.from[p.from.length - 1]}` : p.from[0] ?? "A connected AI";
  return (
    <section className="room-handoff" role="region" aria-labelledby={`handoff-${p.upto}`}>
      <div className="room-handoff-head" id={`handoff-${p.upto}`}>Approve handoff to {p.name}</div>
      <p className="room-handoff-text">
        {who} replied from outside this OS. {p.name} has tools on this computer, so {p.name} reads {p.from.length > 1 ? "those replies" : "that reply"} only with your OK. {HANDOFF_SKIP[p.kind]}
      </p>
      <div className="room-handoff-actions">
        <Button kind="primary" className="room-handoff-btn" disabled={!!busy} onClick={onGo}>{busy === "approve" ? "Starting…" : `Let ${p.name} ${HANDOFF_GO[p.kind]}`}</Button>
        <Button kind="ghost" className="room-handoff-btn" disabled={!!busy} onClick={onSkip}>{busy === "dismiss" ? "Skipping…" : "Skip"}</Button>
      </div>
    </section>
  );
}

const lastDelibRunning = (room: Room) => { const last = [...room.messages].reverse().find((m) => m.kind !== "system" || m.delib); return !!last?.delib && !room.messages.some((m) => m.delib === last.delib && m.role === "plan"); };

/** One deliberation: the plan on top (or where it stands), and every take folded underneath (who, model, how long). */
function Deliberation({ lines, nm, head, body, running, speaking }: {
  lines: Msg[]; nm: (x: string, said?: string) => string; head: (m: Msg, extra?: React.ReactNode) => React.ReactNode; body: (m: Msg) => React.ReactNode; running: boolean; speaking: string | null;
}) {
  const plan = lines.find((m) => m.role === "plan");
  const takes = lines.filter((m) => m.role === "take");
  const notes = lines.filter((m) => m.kind === "system");
  const said = takes.filter((m) => m.kind === "message").length;
  // with no plan, the newest note stands where the plan would be (why it stopped, or that it waits on the owner's OK),
  // and isn't said a second time under the takes
  const last = !plan && !running && notes.length ? notes[notes.length - 1] : null;
  return (
    <section className={`room-delib ${plan ? "done" : ""}`} aria-label="Deliberation">
      <div className="room-delib-head">
        <span className="label">{plan ? "Plan" : "Deliberating"}</span>
        <span className="dim">{said} take{said === 1 ? "" : "s"}{plan ? ` · written by ${nm(plan.from, plan.name)}` : ""}</span>
      </div>
      {plan ? <div className="room-plan">{head(plan)}{body(plan)}</div>
        : <div className="room-plan pending dim">{running ? (speaking ? `${nm(speaking)} is on it…` : "Starting…") : last ? last.text : "No plan was written."}</div>}
      {takes.length > 0 && <div className="room-takes">
        {takes.map((m) => m.kind === "pass"
          ? <div key={m.id} className="room-take passed dim">{nm(m.from, m.name)} passed</div>
          : <details key={m.id} className="room-take">
              <summary>
                <ChevronRight size={12} className="room-take-chev" aria-hidden />
                <b title={m.ms !== undefined ? `Took ${took(m.ms)}` : undefined}>{nm(m.from, m.name)}</b>
                {m.model && <ModelBadge text={m.model} />}
                <span className="room-take-peek ellipsis">{m.text.replace(/\s+/g, " ").slice(0, 140)}</span>
              </summary>
              <div className="room-take-body">{body(m)}</div>
            </details>)}
      </div>}
      {notes.filter((m) => m !== last && !/^Deliberating/.test(m.text)).map((m) => <div key={m.id} className="room-sys">{m.text}</div>)}
    </section>
  );
}

export function RoomsMain() {
  const { s } = useStore();
  if (!s.crewRoom || s.crewRoom === "new") return <div className="flush-scroll"><NewRoom /></div>;
  return <RoomView key={s.crewRoom} id={s.crewRoom} />; // a room of its own each time: its box, its state, its polls
}
