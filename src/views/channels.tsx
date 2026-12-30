// Crew → Channels (engine: server/channels.ts): the owner's own channels, in sections, in place of Discord.
// The side panel lists them (unread count, Needs you); the main area is one channel's feed with the box floating over
// its end, the catch-up page (everything unread, across channels), or the new-channel form.
// A message sent to an agent from a channel is an ordinary Crew chat: its state word is the Crew list's own
// (src/lib/chat-marks.ts), and Open thread shows it in Crew.
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, Check, ChevronRight, CornerDownRight, ExternalLink, Hash, Link2Off, ListFilter, Plus, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { holdsSecretLine, SECRET_NOT_CHAT } from "../lib/secret-line";
import { keyIn } from "../lib/secret-shape";
import { useKeyStop } from "../components/KeyGuard";
import { api, patch, post, del } from "../lib/api";
import { ask, last as lastAnswer, open, refused } from "../lib/answers";
import { channelUrl } from "../lib/chat-ahead";
import { agentId, has, OWNER, VIEW_ONLY } from "../lib/instance";
import { isPhone } from "../lib/viewport";
import { ago } from "../lib/format";
import { useProjects } from "../lib/projects";
import { refreshMarks, useChatMarks, type ChatState } from "../lib/chat-marks";
import { SideSection } from "../components/SideSection";
import { Button, Empty, FoldButton, IconButton, Loading, Markdown, Menu, PageHead, Portrait, Switch, ToolHead } from "../components/ui";
import { NeedRow } from "../components/NeedRow";
import { confirmBox, promptBox } from "../components/Dialog";
import { LogoLoader } from "../components/Logo";
import { openMenu, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { ComposerExpandToggle, JumpToLatest, useChatFloat, useComposerGrow } from "../components/ChatFloat";
import { StateWord } from "./crew-chats";
import { reloadChannels, sorted, useChannels } from "../lib/channels-data";
import { draftKey, readDraft, settleDraft, useDraft } from "../lib/drafts";
import { FEED_SINCE_MAX, LIMITS, mentioned, threadKey, webHref, type CatchUp, type Channel, type ChannelPost, type ChannelRow, type Feed, type Overview, type ReadResult, type Section, type ThreadRef } from "../lib/channels";
import { when } from "./crew-when";
import "./rooms.css";
import "./channels.css";

const said = (d: ReturnType<typeof useStore>["d"], e: any, fallback: string) => toast(d, typeof e?.message === "string" && e.message ? e.message : fallback, true);
/** After marking read: said plainly when some linked chats couldn't be (their agent's list wasn't readable just now, or
 *  this page hadn't loaded it), never passed off as all read. */
function readSaid(d: ReturnType<typeof useStore>["d"], r: ReadResult, all = false) {
  if (!r.skipped) { if (all) toast(d, "Everything is marked read."); return; }
  const who = r.skippedAgents.length ? r.skippedAgents.join(" and ") : "an agent";
  toast(d, `Marked read, except ${r.skipped === 1 ? "a chat" : `${r.skipped} chats`} with ${who}: that list couldn't be read just now. Try again in a moment.`, true);
}

// which channel's settings to show as soon as it opens (the side panel's Edit channel), and which section a new one starts in
let wantSettings: string | null = null, newIn: string | null = null;

// ── side panel ───────────────────────────────────────────
const CLOSED_KEY = "bwos.channels.closed", FILTER_KEY = "bwos.channels.unread";
const stored = <T,>(key: string, d: T): T => { try { const v = localStorage.getItem(key); return v === null ? d : (JSON.parse(v) as T); } catch { return d; } };
const keep = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} };

/** Crew's side panel: the Channels section. */
export function ChannelsSection() {
  const { s, d } = useStore();
  const { data, error } = useChannels();
  const marks = useChatMarks();
  const [closed, setClosed] = useState<string[]>(() => stored<string[]>(CLOSED_KEY, []));
  const [unreadOnly, setUnreadOnly] = useState<boolean>(() => stored(FILTER_KEY, false));
  const can = !VIEW_ONLY;
  const open = (id: string) => { d({ type: "crewChannel", id }); if (isPhone()) d({ type: "side", open: false }); };
  const toggle = (id: string) => setClosed((c) => { const next = c.includes(id) ? c.filter((x) => x !== id) : [...c, id]; keep(CLOSED_KEY, next); return next; });
  const sections = sorted(data?.sections ?? []);
  const here = s.crewMode === "channel" ? s.crewChannel : null;

  const act = async (run: () => Promise<unknown>, fail: string) => { try { await run(); reloadChannels(0); } catch (e) { said(d, e, fail); } };
  const addSection = async () => {
    const name = (await promptBox({ title: "New section", label: "Name", yes: "Add section" }))?.trim();
    if (name) void act(() => post("/os/api/channels/sections", { name }), "Couldn't add that section. Try again in a moment.");
  };
  const newChannel = (sectionId?: string) => { newIn = sectionId ?? null; open("new"); };
  const moveSection = (sec: Section, by: number) => {
    const ids = sections.map((x) => x.id), i = ids.indexOf(sec.id), j = i + by;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void act(() => post("/os/api/channels/sections/order", { ids }), "Couldn't move that section. Try again in a moment.");
  };
  const sectionMenu = (e: React.MouseEvent, sec: Section) => {
    const i = sections.findIndex((x) => x.id === sec.id);
    openMenu(e, [
      { label: "New channel here", onClick: () => newChannel(sec.id) },
      { label: "Rename section…", onClick: async () => { const name = (await promptBox({ title: "Rename section", label: "Name", value: sec.name, yes: "Rename" }))?.trim(); if (name && name !== sec.name) void act(() => patch(`/os/api/channels/sections/${sec.id}`, { name }), "Couldn't rename that section. Try again in a moment."); } },
      { label: "Move up", disabled: i <= 0, onClick: () => moveSection(sec, -1) },
      { label: "Move down", disabled: i >= sections.length - 1, onClick: () => moveSection(sec, 1) },
      "sep",
      { label: "Archive section…", danger: true, onClick: async () => { if (await confirmBox({ title: `Archive "${sec.name}" and its channels?`, body: "Nothing is deleted: bring them back from Catch up.", yes: "Archive" })) void act(() => patch(`/os/api/channels/sections/${sec.id}`, { archived: true }), "Couldn't archive that section. Try again in a moment."); } },
    ], sec.name);
  };
  const channelMenu = (e: React.MouseEvent, c: ChannelRow, list: ChannelRow[]) => {
    const i = list.findIndex((x) => x.id === c.id);
    const reorder = (by: number) => {
      const ids = list.map((x) => x.id), j = i + by;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
      void act(() => post("/os/api/channels/order", { sectionId: c.sectionId, ids }), "Couldn't move that channel. Try again in a moment.");
    };
    const row = e.currentTarget as HTMLElement;
    const items: MenuItem[] = [{ label: "Open", onClick: () => open(c.id) }];
    if (can) items.push(
      { label: "Mark read", disabled: !c.unread, onClick: () => void act(() => post<ReadResult>(`/os/api/channels/${c.id}/read`, { upTo: marks.tops }).then((r) => { refreshMarks(); readSaid(d, r); }), "Couldn't mark that channel read. Try again in a moment.") },
      "sep",
      { label: "Edit channel…", onClick: () => { wantSettings = c.id; open(c.id); dispatchEvent(new CustomEvent("channels-edit", { detail: c.id })); } },
      { label: "Move up", disabled: i <= 0, onClick: () => reorder(-1) },
      { label: "Move down", disabled: i >= list.length - 1, onClick: () => reorder(1) },
      ...(sections.length > 1 ? [{ label: "Move to section…", onClick: () => openMenuFrom(row, sections.map((sec) => ({
        label: sec.name, on: sec.id === c.sectionId, onClick: () => { if (sec.id !== c.sectionId) void act(() => patch(`/os/api/channels/${c.id}`, { sectionId: sec.id }), "Couldn't move that channel. Try again in a moment."); },
      })), "Move to section") }] : []),
      "sep",
      { label: "Archive", danger: true, onClick: async () => { if (await confirmBox({ title: `Archive #${c.name}?`, body: "Nothing is deleted: bring it back from Catch up.", yes: "Archive" })) void act(() => patch(`/os/api/channels/${c.id}`, { archived: true }).then(() => { if (here === c.id) d({ type: "crewChannel", id: "catchup" }); }), "Couldn't archive that channel. Try again in a moment."); } },
    );
    openMenu(e, items, `#${c.name}`);
  };

  const total = data?.unread ?? 0, needs = data?.needsYou ?? 0;
  return (
    <SideSection id="crew.channels" label="Channels" right={<>
      <Button kind="ghost" size="sm" className="ch-filter" pressed={unreadOnly} icon={<ListFilter size={12} />}
        title={unreadOnly ? "Showing only channels with something new. Press for all of them." : "Catch up: show only the channels with something new"}
        onClick={() => { const next = !unreadOnly; setUnreadOnly(next); keep(FILTER_KEY, next); if (next) open("catchup"); }}>
        {needs > 0 ? <span className="ch-needs-word">Needs you</span> : total > 0 ? `${total} unread` : "Unread"}
      </Button>
      {can && <Menu label="New channel or section" icon={<Plus size={14} />} title="Channels"
        items={[{ label: "New channel", onClick: () => newChannel() }, { label: "New section", onClick: () => void addSection() }]} />}
    </>}>
      {error && !data && <div className="row dim ch-note">Channels can't be reached right now.</div>}
      {sections.map((sec) => {
        const all = sorted((data?.channels ?? []).filter((c) => c.sectionId === sec.id && !c.archived));
        const list = unreadOnly ? all.filter((c) => c.unread > 0 || c.needsYou > 0 || c.id === here) : all;
        if (unreadOnly && !list.length) return null;
        const shut = closed.includes(sec.id) && !unreadOnly;
        const hidden = shut ? all.reduce((n, c) => n + c.unread, 0) : 0;
        return (
          <Fragment key={sec.id}>
            <div className="ch-cat" data-ctx="" onContextMenu={can ? (e) => sectionMenu(e, sec) : undefined}>
              <FoldButton quiet className="ch-cat-toggle" open={!shut} onToggle={() => toggle(sec.id)} title={shut ? "Show its channels" : "Hide its channels"}
                label={<span className="ch-cat-name ellipsis">{sec.name}</span>}
                count={hidden > 0 ? <span className="count ch-unread"><i className="cm-dot" aria-hidden />{hidden}</span> : undefined} />
              {can && <IconButton className="ch-cat-add" label={`New channel in ${sec.name}`} icon={<Plus size={12} />} onClick={() => newChannel(sec.id)} />}
            </div>
            {!shut && list.map((c) => (
              <button key={c.id} data-warm={`channel:${c.id}`} className={`row sub ch-row ${here === c.id ? "selected" : ""} ${c.unread || c.needsYou ? "unread" : ""}`} data-ctx="" onContextMenu={(e) => channelMenu(e, c, all)}
                onClick={() => open(c.id)} title={c.description || `#${c.name}`}>
                <Hash size={12} className="ch-hash" />
                <span className="ellipsis">{c.name}</span>
                {c.needsYou > 0 ? <span className="count must ch-needs" title={`${c.needsYou} waiting on you`}>Needs you</span>
                  : c.unread > 0 ? <span className="count ch-unread" title={`${c.unread} unread`}><i className="cm-dot" aria-hidden />{c.unread}</span> : null}
              </button>
            ))}
            {!shut && !all.length && !unreadOnly && can && <button className="row sub dim" onClick={() => newChannel(sec.id)}><Plus size={12} /> <span>Add a channel</span></button>}
          </Fragment>
        );
      })}
      {data && unreadOnly && !data.channels.some((c) => !c.archived && (c.unread > 0 || c.needsYou > 0)) && <div className="row sub dim ch-note">All caught up.</div>}
      {data && !sections.length && can && <button className="row dim" onClick={() => void addSection()}><Plus size={12} /> <span>Add a section</span></button>}
    </SideSection>
  );
}

// ── main area ────────────────────────────────────────────
export function ChannelsMain() {
  const { s } = useStore();
  if (s.crewChannel === "new") return <div className="flush-scroll"><NewChannel /></div>;
  if (!s.crewChannel || s.crewChannel === "catchup") return <div className="flush-scroll"><CatchUpPage /></div>;
  return <ChannelView id={s.crewChannel} key={s.crewChannel} />;
}

function agentName(id: string | null, data: Overview | null) {
  return id ? data?.agents.find((a) => a.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1) : "";
}

// The fields a channel has, for the new-channel form and a channel's settings.
type Draft = { name: string; description: string; sectionId: string; defaultAgent: string; autoReply: boolean; project: string };
function ChannelFields({ f, set, sections, data }: { f: Draft; set: (p: Partial<Draft>) => void; sections: Section[]; data: Overview | null }) {
  const { projects } = useProjects();
  return (
    <div className="panel set-panel ch-fields">
      <div className="set-row">
        <div><div className="set-label">Name</div><div className="set-hint help">Short, like research or client-updates. Agents post to it by this name.</div></div>
        <input className="input set-ctl ch-in" value={f.name} maxLength={LIMITS.name} placeholder="e.g. research" aria-label="Channel name" onChange={(e) => set({ name: e.target.value })} />
      </div>
      <div className="set-row">
        <div><div className="set-label">What it's for</div><div className="set-hint help">One line. It shows at the top of the channel, and agents read it to pick the right one.</div></div>
        <input className="input set-ctl ch-in wide" value={f.description} maxLength={LIMITS.description} placeholder="e.g. Questions to look into, and what came back" aria-label="What the channel is for" onChange={(e) => set({ description: e.target.value })} />
      </div>
      <div className="set-row">
        <div><div className="set-label">Section</div></div>
        <select className="select set-ctl ch-in" value={f.sectionId} aria-label="Section" onChange={(e) => set({ sectionId: e.target.value })}>
          {sections.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </div>
      <div className="set-row">
        <div><div className="set-label">Who answers</div><div className="set-hint help">Nobody: a place to drop notes and links, and for agents to post in. You can still @mention an agent in any message.</div></div>
        <select className="select set-ctl ch-in" value={f.defaultAgent} aria-label="Who answers" onChange={(e) => set({ defaultAgent: e.target.value, autoReply: e.target.value ? f.autoReply || !f.defaultAgent : false })}>
          <option value="">Nobody</option>
          {(data?.agents ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          {f.defaultAgent && !data?.agents.some((a) => a.id === f.defaultAgent) && <option value={f.defaultAgent}>{agentName(f.defaultAgent, data)} (not reachable)</option>}
        </select>
      </div>
      <div className="set-row">
        <div><div className="set-label">Answer every message</div><div className="set-hint">{f.defaultAgent ? `On: whatever you post here goes to ${agentName(f.defaultAgent, data)}. Off: only when you @mention them or start a thread.` : "Pick who answers first."}</div></div>
        <Switch className="ch-switch" checked={f.autoReply} label="Answer every message" disabled={!f.defaultAgent} onChange={(on) => set({ autoReply: on })} />
      </div>
      {has("projects") && projects.length > 0 && <div className="set-row">
        <div><div className="set-label">Project</div><div className="set-hint help">Optional. The project this channel is about.</div></div>
        <select className="select set-ctl ch-in" value={f.project} aria-label="Project" onChange={(e) => set({ project: e.target.value })}>
          <option value="">None</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>}
    </div>
  );
}

function NewChannel() {
  const { d } = useStore();
  const { data } = useChannels();
  const sections = sorted(data?.sections ?? []);
  const [f, setF] = useState<Draft>({ name: "", description: "", sectionId: newIn ?? "", defaultAgent: "", autoReply: false, project: "" });
  const [busy, setBusy] = useState(false);
  const sectionId = sections.some((x) => x.id === f.sectionId) ? f.sectionId : sections[0]?.id ?? "";
  const create = async () => {
    setBusy(true);
    try {
      const c = await post<Channel>("/os/api/channels", { name: f.name, description: f.description, sectionId, defaultAgent: f.defaultAgent || null, autoReply: f.autoReply, project: f.project || null });
      newIn = null;
      reloadChannels(0);
      d({ type: "crewChannel", id: c.id });
    } catch (e) { said(d, e, "Couldn't make that channel. Try again in a moment."); } finally { setBusy(false); }
  };
  return (
    <div className="page narrow ch-page">
      <PageHead
        title="New Channel" help="A channel is a place for one kind of thing: notes and links you drop in, what your agents report back, or a running chat with one agent." />
      {data && !sections.length
        ? <Empty title="Add a section first">Channels live in sections. Use the + beside Channels in the side panel to add one.</Empty>
        : <>
          <ChannelFields f={{ ...f, sectionId }} set={(p) => setF((x) => ({ ...x, ...p }))} sections={sections} data={data} />
          <div className="ch-actions end">
            <Button kind="ghost" onClick={() => d({ type: "crewChannel", id: "catchup" })}>Cancel</Button>
            <Button kind="primary" disabled={busy || !f.name.trim() || !sectionId} onClick={create}>Create channel</Button>
          </div>
        </>}
    </div>
  );
}

function ChannelSettings({ c, onClose }: { c: ChannelRow; onClose: () => void }) {
  const { d } = useStore();
  const { data } = useChannels();
  const sections = sorted(data?.sections ?? []);
  const start: Draft = { name: c.name, description: c.description, sectionId: c.sectionId, defaultAgent: c.defaultAgent ?? "", autoReply: c.autoReply, project: c.project ?? "" };
  const [f, setF] = useState<Draft>(start);
  const [busy, setBusy] = useState(false);
  const changed: Record<string, unknown> = {};
  if (f.name.trim() !== c.name) changed.name = f.name;
  if (f.description.trim() !== c.description) changed.description = f.description;
  if (f.sectionId !== c.sectionId) changed.sectionId = f.sectionId;
  if (f.defaultAgent !== (c.defaultAgent ?? "")) changed.defaultAgent = f.defaultAgent || null;
  if (f.autoReply !== c.autoReply) changed.autoReply = f.autoReply;
  if (f.project !== (c.project ?? "")) changed.project = f.project || null;
  const save = async () => {
    setBusy(true);
    try { await patch(`/os/api/channels/${c.id}`, changed); reloadChannels(0); toast(d, "Saved."); onClose(); }
    catch (e) { said(d, e, "Couldn't save that. Try again in a moment."); } finally { setBusy(false); }
  };
  const archive = async () => {
    if (!await confirmBox({ title: `Archive #${c.name}?`, body: "Nothing is deleted: bring it back from Catch up.", yes: "Archive" })) return;
    try { await patch(`/os/api/channels/${c.id}`, { archived: true }); reloadChannels(0); d({ type: "crewChannel", id: "catchup" }); }
    catch (e) { said(d, e, "Couldn't archive that channel. Try again in a moment."); }
  };
  return (
    <div className="ch-settings" role="region" aria-label="Channel settings">
      <ChannelFields f={f} set={(p) => setF((x) => ({ ...x, ...p }))} sections={sections} data={data} />
      <div className="ch-actions">
        <Button kind="ghost" danger onClick={archive}>Archive</Button>
        <span className="ch-address" title="What agents call this channel">Agents post to it as #{c.slug}</span>
        <span className="grow" />
        <Button kind="ghost" onClick={onClose}>Close</Button>
        <Button kind="primary" disabled={busy || !Object.keys(changed).length || !f.name.trim()} onClick={save}>Save</Button>
      </div>
    </div>
  );
}

// The agent's side of one message: what it said back (cut short here; the chat has all of it), or where the reply stands.
function AnswerText({ p, name }: { p: ChannelPost; name: string }) {
  const a = p.answer;
  if (!a) return null;
  if (a.state === "working") return <div className="room-working ch-working"><LogoLoader size={20} title="Working" /><span><b>{name}</b> is working on a reply…</span></div>;
  if (a.state === "done") return a.text ? <div className="room-body ch-answer"><Markdown source={a.text} webOnly /></div> : <div className="ch-quiet">{name} finished without saying anything here. Open the thread to see what they did.</div>;
  return <>
    {a.text && <div className="room-body ch-answer"><Markdown source={a.text} webOnly /></div>}
    <div className="ch-quiet">{a.state === "stopped" ? "The reply was stopped." : p.threadRef ? `${name}'s reply didn't finish. Open the thread to see what happened.` : `${name} couldn't be reached, so nothing was sent.`}</div>
  </>;
}

// Where the box's message goes, kept with what's typed (src/lib/drafts.ts): Just a note or New thread (and who with),
// and the chat a reply goes into (the post it answers, and whose chat that is). Per channel, like the words.
type Route = { mode: "auto" | "note" | "new"; pick: string; reply: (ThreadRef & { id: string }) | null };
const NO_ROUTE: Route = { mode: "auto", pick: "", reply: null };
/** What was kept, read as a route (whatever this tab's storage holds: anything that isn't one counts as none). */
function routeOf(v: unknown): Route {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, any>, to = r.reply;
  return {
    mode: r.mode === "note" || r.mode === "new" ? r.mode : "auto", pick: typeof r.pick === "string" ? r.pick : "",
    reply: to && typeof to === "object" && typeof to.id === "string" && typeof to.profile === "string" && typeof to.session === "string" ? { id: to.id, profile: to.profile, session: to.session } : null,
  };
}

function ChannelView({ id }: { id: string }) {
  const { s, d } = useStore();
  const { data } = useChannels();
  const marks = useChatMarks();
  const [feed, setFeed] = useState<Feed | null>(() => lastAnswer<Feed>(channelUrl(id))); // the channel's newest posts, back to the oldest one this page holds
  const [err, setErr] = useState<string | null>(null);
  // what's typed stays with its channel (src/lib/drafts.ts): switching channels, or a reload, doesn't lose it; and
  // where it's going stays with it (a note, a new thread and who with, the chat it replies in)
  const draft = draftKey("channel", id), routeKey = draftKey("channel-route", id);
  const [text, setText] = useDraft(draft, "", (v) => (holdsSecretLine(v) || keyIn(v) ? undefined : v)); // (a /secret line anywhere: never saved)
  const [kept, keepRoute] = useDraft<unknown>(routeKey, NO_ROUTE);
  const route = routeOf(kept), mode = route.mode, replyTo = route.reply;
  const setRoute = (p: Partial<Route>) => keepRoute((v: unknown) => ({ ...routeOf(v), ...p }));
  const [settings, setSettings] = useState(wantSettings === id);
  const [readLine, setReadLine] = useState<number | undefined>(undefined); // where "New" starts: the place the channel was read up to when it was opened
  const [sending, setSending] = useState(false);
  const scroller = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), floatBox = useRef<HTMLDivElement>(null);
  const can = !VIEW_ONLY;
  // asks are numbered: an answer is used only while it's still the newest one asked, so one that comes back late (a slow
  // refresh behind a newer one) never puts older posts over newer. `held`: the place of the oldest post on the page;
  // a refresh asks for everything from there on, whole, so however many posts came in since, none are skipped.
  const asked = useRef(0), held = useRef<number | null>(null), lineAgain = useRef(false), onPage = useRef<Feed | null>(null);
  const show = (f: Feed) => { onPage.current = f; held.current = f.posts[0]?.seq ?? held.current; setFeed(f); };

  const load = useCallback(() => {
    const n = ++asked.current, since = held.current;
    return (since ? api<Feed>(`${channelUrl(id)}?since=${since}`) : n === 1 ? open<Feed>(channelUrl(id)) : ask<Feed>(channelUrl(id))).then((f) => {
      if (n !== asked.current) return;
      // more came in than one refresh carries: what the page already held before that cut stays where it is
      const now = onPage.current, first = f.posts[0]?.seq;
      const before = now && since && first !== undefined && first > since && f.posts.length >= FEED_SINCE_MAX ? now.posts.filter((p) => p.seq < first) : [];
      show(before.length ? { ...f, posts: [...before, ...f.posts], more: now!.more, threads: { ...now!.threads, ...f.threads } } : f);
      setErr(null);
      setReadLine((r) => (r === undefined || lineAgain.current ? f.channel.readSeq : r));
      lineAgain.current = false;
    }, (e) => { if (n !== asked.current) return; if (refused(e)) { onPage.current = null; held.current = null; setFeed(null); } setErr(String(e?.message ?? e)); });
  }, [id]);
  useEffect(() => { if (wantSettings === id) wantSettings = null; void load(); }, [id, load]);
  useEffect(() => {
    const moved = (e: Event) => { const ch = (e as CustomEvent).detail?.channel; if (ch === id || ch === "*") void load(); };
    const edit = (e: Event) => { if ((e as CustomEvent).detail === id) { wantSettings = null; setSettings(true); } };
    // the live stream came back, or the tab did: whatever moved meanwhile was never heard, so the channel is read again
    const back = () => void load();
    const seen = () => { if (document.visibilityState === "visible") void load(); };
    addEventListener("channels-live", moved); addEventListener("channels-edit", edit); addEventListener("notify-hello", back); document.addEventListener("visibilitychange", seen);
    return () => { removeEventListener("channels-live", moved); removeEventListener("channels-edit", edit); removeEventListener("notify-hello", back); document.removeEventListener("visibilitychange", seen); };
  }, [id, load]);
  // a reply being read on the server: looked at again while one is on the way, in case the live stream is down
  const working = feed?.posts.some((p) => p.answer?.state === "working") ?? false;
  useEffect(() => { if (!working || s.demo) return; const t = setInterval(load, 4000); return () => clearInterval(t); }, [working, id, s.demo, load]);

  const posts = feed?.posts ?? [];
  const last = posts[posts.length - 1], more = !!feed?.more;
  const float = useChatFloat(scroller, floatBox, id, `${posts.length}:${last?.id ?? ""}:${last?.answer?.state ?? ""}:${last?.answer?.text.length ?? 0}`, !!feed && !err && !settings);
  const grow = useComposerGrow(box, text);
  const keyStop = useKeyStop(d);

  if (err && !feed) return (
    <div className="page"><div className="banner alert">{/isn't there any more|archived/i.test(err) ? "That channel isn't here any more." : <>This channel can't be opened right now. <Button size="sm" onClick={() => void load()}>Try again</Button></>}</div>
      <Button style={{ marginTop: 12 }} onClick={() => d({ type: "crewChannel", id: "catchup" })}>Back to Catch up</Button></div>
  );
  if (!feed) return <div className="page"><Loading label="Opening the channel…" /></div>;
  const c = data?.channels.find((x) => x.id === id) ?? feed.channel;
  const agents = data?.agents ?? [];
  const nameOf = (profile: string) => agentName(profile, data);
  // the Crew list's own marks once they're loaded for that agent; before that (and in demo mode) what came with the feed
  const stateOf = (r: ThreadRef): ChatState => (!s.demo && marks.tops[r.profile] !== undefined ? marks.chats[r.profile]?.[r.session] ?? {} : feed.threads[threadKey(r)] ?? {});
  const newestOf = new Map<string, string>();
  for (const p of posts) if (p.threadRef) newestOf.set(threadKey(p.threadRef), p.id);

  const openThread = (r: ThreadRef) => { d({ type: "comms", profile: r.profile, session: r.session }); d({ type: "crew", mode: "chat" }); };
  const markRead = async () => {
    try {
      const r = await post<ReadResult>(`/os/api/channels/${id}/read`, { upTo: marks.tops });
      // the New line goes at once (everything on the page is read), then sits wherever the channel is read up to now
      setReadLine(onPage.current?.posts.at(-1)?.seq ?? 0);
      lineAgain.current = true;
      refreshMarks(); reloadChannels(0); void load();
      readSaid(d, r);
    } catch (e) { said(d, e, "Couldn't mark it read. Try again in a moment."); }
  };
  // the posts before the oldest one on the page, by its place (not by how many are on the page: posts that came in
  // since don't move where "earlier" starts)
  const loadEarlier = async () => {
    const first = posts[0];
    if (!first) return;
    const n = ++asked.current;
    try {
      const f = await api<Feed>(`/os/api/channels/${id}?before=${first.seq}`);
      const now = onPage.current;
      if (n !== asked.current || !now || now.posts[0]?.seq !== first.seq) return void load(); // the channel was read again meanwhile: that reading stands
      show({ ...now, posts: [...f.posts, ...now.posts], more: f.more, threads: { ...f.threads, ...now.threads } });
    } catch (e) { said(d, e, "Couldn't load earlier posts. Try again in a moment."); }
  };
  const remove = async (p: ChannelPost) => {
    if (!await confirmBox(p.threadRef ? { title: "Take this off the channel?", body: "The chat itself stays in Crew.", yes: "Take it off" } : { title: "Remove this post from the channel?", yes: "Remove", danger: true })) return;
    try { await del(`/os/api/channels/${id}/posts/${p.id}`); reloadChannels(0); void load(); }
    catch (e) { said(d, e, "Couldn't remove that. Try again in a moment."); }
  };
  // Reply is offered only for a chat Hermes' own database confirms can be written in from here (server/channels.ts
  // `access`). One that came in from Discord or a schedule, one Hermes no longer has, or one nobody can vouch for right
  // now (its database can't be read) is still a link to open, never a reply (the server refuses one too).
  const canReply = (r: ThreadRef) => !!feed.threads[threadKey(r)]?.writable;
  // a reply kept in the box whose chat is on this page and can't be written in now: said in the box, and not sent
  const replyState = replyTo ? feed.threads[threadKey(replyTo)] : undefined, replyShut = !!replyState && !replyState.writable;
  const pick = agents.some((a) => a.id === route.pick) ? route.pick : "";

  // who a message goes to, by the server's own rule (server/channels.ts ownerPost), so the box can say it before Send
  const named = mentioned(text, agents)[0] ?? null;
  const target = replyTo ? replyTo.profile : mode === "note" ? null : pick || named || (c.autoReply ? c.defaultAgent : null) || (mode === "new" ? c.defaultAgent : null);
  const continues = !!target && !replyTo && mode !== "new" && posts.some((p) => p.kind === "thread" && p.threadRef?.profile === target);
  const goes = replyShut ? `That chat with ${nameOf(target!)} can't be written in from here right now.` : replyTo ? `Goes to ${nameOf(target!)}, in that chat.` : !target ? (mode === "new" ? "Pick who the new thread is with." : "A note. Nobody answers.")
    : mode === "new" || !continues ? `Starts a new chat with ${nameOf(target)}.` : `Goes to ${nameOf(target)}, in this channel's running chat.`;
  const send = async () => {
    const typed = text, words = typed.trim(), went = kept;
    if (!words || sending || replyShut || (mode === "new" && !target)) return;
    if (holdsSecretLine(words)) return toast(d, SECRET_NOT_CHAT, true); // (never sent: the box keeps it for you to take out)
    if (keyStop(words, `${id} ${mode} ${replyTo?.id ?? target ?? ""}`)) return;
    setSending(true);
    try {
      const r = await post<{ post: ChannelPost }>(`/os/api/channels/${id}/posts`, { text: words, ...(replyTo ? { reply: replyTo.id } : mode === "note" ? { note: true } : mode === "new" ? { thread: "new", agent: target } : {}) });
      // only what was sent leaves the box: anything typed while it was on its way stays
      const now = readDraft(draft, "");
      if (now === typed) setText(""); else if (now.startsWith(typed)) setText(now.slice(typed.length).replace(/^\s+/, ""));
      // and where it went is let go only while it's still that: a mode or a reply picked meanwhile is the next message's
      settleDraft<unknown>(routeKey, went, NO_ROUTE);
      setReadLine(r.post.seq);
      float.toEnd();
      reloadChannels(0); void load();
    } catch (e) { said(d, e, "That didn't go. Try again in a moment."); } finally { setSending(false); }
  };
  const insert = (tag: string) => { setText((v) => (v && !v.endsWith(" ") ? v + " " : v) + tag + " "); box.current?.focus(); };
  const startThread = () => { setRoute({ reply: null, mode: "new", pick: c.defaultAgent && agents.some((a) => a.id === c.defaultAgent) ? c.defaultAgent : agents[0]?.id ?? "" }); box.current?.focus(); };
  const replyIn = (p: ChannelPost) => { if (p.threadRef) setRoute({ reply: { id: p.id, ...p.threadRef }, mode: "auto" }); box.current?.focus(); };
  const postItems = (p: ChannelPost): MenuItem[] => [
    ...(p.threadRef ? [{ label: "Open thread", onClick: () => openThread(p.threadRef!) }, ...(canReply(p.threadRef) ? [{ label: "Reply in thread", onClick: () => replyIn(p) }] : []), "sep" as const] : []),
    { label: p.threadRef ? "Take off the channel…" : "Remove post…", danger: true, disabled: p.answer?.state === "working", onClick: () => void remove(p) },
  ];

  const asks = agents.filter((a) => a.id !== c.defaultAgent || !c.autoReply); // (who a message can be sent to by name)
  let lined = false;
  return (
    <div className="studio chat-float-host ch-view" style={{ position: "relative" }}>
      <ToolHead className="ch-top" title={<span className="ch-name"><Hash size={18} aria-hidden /> {c.name}</span>}
        sub={(c.description || c.defaultAgent) && <>
          {c.description && <span className="ch-topic" title={c.description}>{c.description.replace(/\.$/, "")}</span>}
          {c.defaultAgent && <span className="ch-agent">{nameOf(c.defaultAgent)} answers{c.autoReply ? "" : " when you ask"}</span>}
        </>}>
        {can && (c.unread > 0 || c.needsYou > 0) && <Button onClick={markRead}>Mark read</Button>}
        {can && <Menu label="More for this channel" align="end" items={[
          ...(agents.length ? [{ label: "New thread", note: "A fresh chat with an agent, from here", onClick: startThread }] : []),
          { label: "Channel settings", on: settings, onClick: () => setSettings((v) => !v) },
        ]} />}
      </ToolHead>
      {settings && <ChannelSettings c={c} onClose={() => setSettings(false)} />}
      <div className="studio-grid" ref={scroller} hidden={settings}>
        <div className="room-log ch-log">
          {more && <Button kind="ghost" size="sm" className="ch-earlier" onClick={loadEarlier}>Show earlier posts</Button>}
          {!posts.length && <Empty title={`Nothing in #${c.name} yet`}>{c.defaultAgent && c.autoReply ? `Write below and ${nameOf(c.defaultAgent)} answers.` : "Drop a note or a link below. Your agents can post here too."}</Empty>}
          {posts.map((p) => {
            const mine = p.by === "owner";
            const fresh = !mine && readLine !== undefined && p.seq > readLine;
            const line = fresh && !lined;
            if (line) lined = true;
            const ref = p.threadRef, who = ref ? nameOf(ref.profile) : "";
            const head = ref && newestOf.get(threadKey(ref)) === p.id;
            const st = ref ? stateOf(ref) : {};
            return (
              <Fragment key={p.id}>
                {line && <div className="ch-newline" role="separator"><span>New</span></div>}
                <div className={`room-msg row-hover ch-post ${mine ? "me" : ""} ${fresh ? "fresh" : ""} ${p.needsYou ? "needs-you" : ""}`} data-kind={p.kind} data-ctx="" onContextMenu={can ? (e) => openMenu(e, postItems(p), "Post") : undefined}>
                  <div className="room-msg-head">
                    {can && mine && <span className="row-acts"><Menu className="ch-more" label="More for this post" title="Post" items={() => postItems(p)} /></span>}
                    {!mine && <Portrait id={agentId(p.by)} name={p.byName} size="sm" />}
                    <span className={mine ? "room-who sr-only" : "room-who"}>{mine ? OWNER : p.byName}</span>
                    <span className="ch-when" title={when(p.at)}>{p.kind === "filed" ? "Filed chat · " : p.kind === "post" && mine ? "Note · " : ""}{ago(p.at)}</span>
                    {p.needsYou && <span className="ch-needs-you"><i className="need-dot signal" aria-hidden />Needs you</span>}
                    {can && !mine && <span className="row-acts"><Menu className="ch-more" label="More for this post" title="Post" items={() => postItems(p)} /></span>}
                  </div>
                  {p.title && p.kind !== "filed" && <div className="ch-title">{p.title}</div>}
                  {p.body && <div className="room-body"><Markdown source={p.body} webOnly /></div>}
                  {p.links.some((l) => l.withheld || webHref(l.url)) && <div className="ch-links">{p.links.flatMap((l, i) => {
                    // a link the server holds back (one saved before links were checked this closely): neither its address nor its label
                    if (l.withheld) return [<span key={i} className="ch-link withheld" title="This link didn't pass the check Channels gives links now, so it isn't shown."><Link2Off size={12} /> <span className="ellipsis">A link that can't be shown</span></span>];
                    const to = webHref(l.url); return to ? [
                    <a key={i} className="ch-link" href={to} target="_blank" rel="noreferrer noopener" title={to}><ExternalLink size={12} /> <span className="ellipsis">{l.label || to.replace(/^https?:\/\/(www\.)?/, "")}</span></a>,
                  ] : []; })}</div>}
                  {ref && (
                    <div className={`ch-thread row-hover ${head ? "" : "old"} ${p.kind === "filed" ? "filed" : ""}`}>
                      <div className="ch-thread-head">
                        <Portrait id={agentId(ref.profile)} name={who} size="sm" working={st.mark === "working"} />
                        <span className="ch-thread-who ellipsis">{p.kind === "filed" ? (p.title || `Chat with ${who}`) : who}</span>
                        {head && <StateWord state={st} agent={who} done={!!st.done && !st.mark} />}
                        <span className="row-acts">
                          {can && head && canReply(ref) && <Button kind="ghost" size="sm" onClick={() => replyIn(p)}>Reply</Button>}
                          <Button kind="ghost" size="sm" onClick={() => openThread(ref)} title={`Open this chat with ${who} in Crew`}>Open thread</Button>
                        </span>
                      </div>
                      {p.kind === "thread" && <AnswerText p={p} name={who} />}
                    </div>
                  )}
                  {p.kind === "thread" && !ref && <div className="ch-thread"><AnswerText p={p} name={agentName(p.to ?? c.defaultAgent, data) || "Your agent"} /></div>}
                </div>
              </Fragment>
            );
          })}
        </div>
      </div>
      {can && <div className="composer chat-float room-composer ch-composer" ref={floatBox} hidden={settings}>
        <div className="composer-box" data-expand={grow.dataExpand}>
          <ComposerExpandToggle mode={grow.mode} tall={grow.tall} onToggle={grow.toggle} />
          {replyTo && <div className="ch-replying"><CornerDownRight size={12} aria-hidden /> <span className="ellipsis">Replying in the chat with {nameOf(replyTo.profile)}</span>
            <IconButton label="Stop replying" icon={<X size={13} />} onClick={() => setRoute({ reply: null })} /></div>}
          <textarea ref={box} data-draft={draft} rows={2} value={text} maxLength={LIMITS.ownerBody} onChange={(e) => setText(e.target.value)} aria-label={`Message #${c.name}`}
            placeholder={`Message #${c.name}`}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!e.repeat) void send(); } }} />
          <div className="composer-bar">
            {!replyTo && <>
              <Menu label="Who it goes to" icon={<Plus size={16} />} prefer="above" items={[
                { label: "Just a note", note: "Kept here, sent to nobody", on: mode === "note", onClick: () => setRoute({ mode: mode === "note" ? "auto" : "note", pick: "" }) },
                ...(agents.length ? [{ label: "New thread", note: "A fresh chat, not the running one", on: mode === "new", onClick: () => (mode === "new" ? setRoute({ mode: "auto", pick: "" }) : startThread()) }] : []),
                ...(mode !== "auto" ? [] : asks.length ? ["sep" as const, ...asks.map((a) => ({ label: `Ask ${a.name}`, onClick: () => insert(`@${a.name.replace(/\s+/g, "-")}`) }))] : []),
              ]} />
              {mode !== "auto" && <Button size="sm" className="ch-mode" pressed title="Back to the usual way" onClick={() => setRoute({ mode: "auto", pick: "" })}>{mode === "note" ? "Just a note" : "New thread"} <X size={12} aria-hidden /></Button>}
              {mode === "new" && agents.length > 1 && <select className="select sm ch-pick" value={target ?? ""} aria-label="Who the new thread is with" onChange={(e) => setRoute({ pick: e.target.value })}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>}
            </>}
            <span className="grow" />
            <span className="ch-goes" aria-live="polite">{goes}</span>
            <Button kind="primary" disabled={!text.trim() || sending || replyShut || (mode === "new" && !target)} onClick={() => void send()}>{target ? "Send" : "Post"} <ArrowUp size={13} /></Button>
          </div>
        </div>
      </div>}
      {!settings && <JumpToLatest float={float} />}
    </div>
  );
}

// Everything unread, across channels: the ones that need the owner first. Also where archived channels come back from.
function CatchUpPage() {
  const { d } = useStore();
  const { data } = useChannels();
  const marks = useChatMarks();
  const [cu, setCu] = useState<CatchUp | null>(null);
  const [err, setErr] = useState(false);
  const [archived, setArchived] = useState<Overview | null>(null);
  const load = () => api<CatchUp>("/os/api/channels/unread").then((r) => { setCu(r); setErr(false); }, () => setErr(true));
  useEffect(() => { void load(); }, [data]);
  const can = !VIEW_ONLY;
  const open = (id: string) => d({ type: "crewChannel", id });
  const readAll = async () => {
    try { const r = await post<ReadResult>("/os/api/channels/read-all", { upTo: marks.tops }); refreshMarks(); reloadChannels(0); readSaid(d, r, true); }
    catch (e) { said(d, e, "Couldn't mark them read. Try again in a moment."); }
  };
  const readOne = async (id: string) => {
    try { const r = await post<ReadResult>(`/os/api/channels/${id}/read`, { upTo: marks.tops }); refreshMarks(); reloadChannels(0); readSaid(d, r); }
    catch (e) { said(d, e, "Couldn't mark it read. Try again in a moment."); }
  };
  const firstOf = (c: CatchUp["channels"][number]) => {
    const p = c.posts[0];
    return p ? <>{p.byName}: {p.title || p.text} · {ago(p.at)}</> : c.section;
  };
  const showArchived = () => api<Overview>("/os/api/channels?archived=1").then(setArchived, (e) => said(d, e, "Couldn't list the archived channels. Try again in a moment."));
  // A section's archive is its own: bringing a section back brings back the channels that went with it (an empty one
  // comes back too), and leaves any channel that was archived on its own, which comes back on its own.
  const restoreSection = async (sec: Section) => {
    try { await patch(`/os/api/channels/sections/${sec.id}`, { archived: false }); reloadChannels(0); void showArchived(); toast(d, `Brought back ${sec.name}.`); }
    catch (e) { said(d, e, "Couldn't bring that back. Try again in a moment."); }
  };
  const restore = async (c: ChannelRow) => {
    try {
      const sec = archived?.sections.find((x) => x.id === c.sectionId);
      if (sec?.archived) await patch(`/os/api/channels/sections/${sec.id}`, { archived: false }); // (a channel can't come back into a section that's put away)
      await patch(`/os/api/channels/${c.id}`, { archived: false });
      reloadChannels(0); void showArchived(); toast(d, sec?.archived ? `Brought back #${c.name} and its section, ${sec.name}.` : `Brought back #${c.name}.`);
    } catch (e) { said(d, e, "Couldn't bring that back. Try again in a moment."); }
  };
  const goneSections = sorted(archived?.sections.filter((x) => x.archived) ?? []);
  const gone = archived?.channels.filter((c) => c.archived) ?? [];
  return (
    <div className="page narrow ch-page">
      <PageHead
        title="Catch Up" help="What's new in your channels since you last read them: what your agents posted, and the chats with a new reply."
        actions={can && cu && cu.channels.length > 0 ? <Button onClick={readAll}>Mark all read</Button> : undefined} />
      {err && !cu && <div className="banner alert">Channels can't be reached right now. <Button size="sm" onClick={() => void load()}>Try again</Button></div>}
      {cu && !cu.channels.length && <Empty title="All caught up">Nothing new in any channel.</Empty>}
      {cu && cu.channels.length > 0 && <div className="needs ch-catch">
        {cu.channels.map((c) => (
          <Fragment key={c.id}>
            <NeedRow tone={c.needsYou ? "signal" : "calm"} title={<><Hash size={13} aria-hidden /> {c.name}</>} meta={firstOf(c)}
              state={c.needsYou > 0 ? <span className="ch-needs-word">Needs you</span> : `${c.unread} new`} onClick={() => open(c.id)}
              acts={can ? <IconButton label={`Mark #${c.name} read`} title="Mark read" icon={<Check size={15} />} onClick={() => void readOne(c.id)} /> : undefined} />
            {/* its chats with something new, each opening its own */}
            {c.threads.map((t) => { const who = agentName(t.profile, data); return (
              <button key={threadKey(t)} type="button" className={`ch-catch-chat ${t.mark === "needs" ? "needs-you" : ""}`} onClick={() => { d({ type: "comms", profile: t.profile, session: t.session }); d({ type: "crew", mode: "chat" }); }}>
                <span className="ellipsis">{t.mark === "needs" ? `${who} is waiting for your OK in a chat` : `${who} replied in a chat`}</span>
                <ChevronRight size={14} className="need-go" aria-hidden />
              </button>
            ); })}
          </Fragment>
        ))}
      </div>}
      {can && <div className="ch-archived">
        <FoldButton quiet open={!!archived} onToggle={(o) => (o ? void showArchived() : setArchived(null))} label="Archived channels" />
        {archived && (!gone.length && !goneSections.length ? <p className="ch-quiet">None.</p> : <div className="panel">
          {goneSections.map((sec) => { const n = archived.channels.filter((c) => c.sectionId === sec.id && !c.archived).length; return (
            <div key={sec.id} className="list-row ch-gone ch-gone-sec">
              <span className="list-row-main"><span className="list-row-title">{sec.name}</span><span className="list-row-meta">A section{n ? ` with ${n} channel${n === 1 ? "" : "s"}` : ", empty"}</span></span>
              <Button size="sm" onClick={() => void restoreSection(sec)}>Bring back</Button>
            </div>
          ); })}
          {gone.map((c) => (
            <div key={c.id} className="list-row ch-gone">
              <span className="list-row-main"><span className="list-row-title"># {c.name}</span><span className="list-row-meta">{archived.sections.find((x) => x.id === c.sectionId)?.name}</span></span>
              <Button size="sm" onClick={() => void restore(c)}>Bring back</Button>
            </div>
          ))}
        </div>)}
      </div>}
    </div>
  );
}
