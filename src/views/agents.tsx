import { Fragment, useEffect, useRef, useState } from "react";
import { BarChart3, CalendarClock, ChevronDown, ChevronRight, Info, MessagesSquare, PartyPopper, Plus, Search, ShieldCheck, Sparkles, SquareTerminal, Users } from "lucide-react";
import { SideSection } from "../components/SideSection";
import { useStore } from "../lib/store";
import { CommsMain, CommsSessions, agentId as profileAgent, useProfiles } from "./comms";
import { UsageMain } from "./usage";
import { openRoom, RoomsList, RoomsMain } from "./rooms";
import { ChannelsMain, ChannelsSection } from "./channels";
import { CrewSearchMain } from "./crew-search";
import { SchedulesMain, useFailingCount } from "./schedules";
import { ApprovalsMain } from "./approvals";
import { SkillsMain } from "./skills";
import { piece } from "../lib/pieces";
import { isPhone, usePhone } from "../lib/viewport";
import { useData } from "../lib/data";
import { Button, EmptyLine, FoldButton, IconButton, PageHead, Portrait, Sec, StatusDot, STATUS_LABEL, Empty } from "../components/ui";
import { ago, usd } from "../lib/format";
import { useScope } from "../lib/projects";
import { newTerminal } from "../lib/terminal";
import { open } from "../lib/answers";
import { PROFILES } from "../lib/chat-ahead";
import { ProjectChatsSection } from "./projects";
import { Agent, has, SOLO, STOCK, stock } from "../lib/instance";
import { ADDON_UIS } from "../../addons/ui";
import type { Shown } from "../lib/addon-ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { AgentRowCounts, markEverythingRead, statusWhy, useUnreadOf, useUnreadTotal } from "./crew-chats";
import { VIEW_ONLY } from "../lib/instance";
import { CrewDesk } from "./crew";
const ADDON_CREW_SIDE = ADDON_UIS.flatMap((u) => (u.crew?.Side ? [u.crew.Side] : []));
const ADDON_CREW_PANELS = Object.assign({}, ...ADDON_UIS.map((u) => u.crew?.panels ?? {})) as Record<string, Shown>;
const ADDON_AGENT = ADDON_UIS.flatMap((u) => (u.AgentSection ? [u.AgentSection] : []));
const RecapMain = piece(() => import("./recap").then((m) => m.RecapMain)); // (its drawings are only fetched by who looks)

// the local builders open terminals: with the terminal switched off there are none
const BUILDERS = [
  { id: "claude", name: "Claude Code", blurb: "Anthropic's coding agent, in a terminal on this computer" },
  { id: "codex", name: "Codex", blurb: "OpenAI's coding agent, in a terminal here, on your ChatGPT plan" },
] as const;
export const locals = () => (has("terminal") ? [...BUILDERS] : []);

export const openAgent = (d: any, a: { id: string; name: string }) =>
  d({ type: "open", tab: { id: `agent:${a.id}`, kind: "agent", view: "agents", title: a.name, payload: { id: a.id } } });

// Crew = everything about the agents in one view (Agents + Comms + Missions merged, 2026-09-28):
// the roster grid, a chat with each agent (their conversations open under them), the Council ledger
// (Missions), AI usage vs subscriptions, Search across every conversation, Schedules (every cron job, timer
// and OS loop), and Approvals (what an agent is waiting on the owner to OK). s.crewMode picks the main area.
function useCrewPick() {
  const { s, d } = useStore();
  const prof = useProfiles();
  const find = (from: typeof prof, id: string) => from?.profiles.find((p) => profileAgent(p.id) === id);
  const profileFor = (id: string) => find(prof, id);
  const wanted = useRef("");
  useEffect(() => () => { wanted.current = ""; }, []);
  const pick = async (a: { id: string; name: string }) => {
    wanted.current = a.id;
    // pressed before the list of who can chat came (a slow line): wait for it rather than show their details by mistake
    const p = find(prof ?? (await open<NonNullable<typeof prof>>(PROFILES).catch(() => null)), a.id);
    if (wanted.current !== a.id) return; // (another agent, or another screen, since)
    if (!p) return openAgent(d, a); // no chat for this agent here (API off, or no key): show their details
    if (s.commsProfile !== p.id) d({ type: "comms", profile: p.id, session: null });
    d({ type: "crew", mode: "chat" });
  };
  const current = s.crewMode === "chat" ? profileAgent(s.commsProfile) : null;
  return { pick, current, profileFor };
}

// Whether the selected agent's conversation list is folded (remembered per browser).
const FOLD_KEY = "bwos.crew.folded";
function useFolded() {
  const [folded, set] = useState<boolean>(() => { try { return localStorage.getItem(FOLD_KEY) === "1"; } catch { return false; } });
  const setFolded = (v: boolean) => { set(v); try { localStorage.setItem(FOLD_KEY, v ? "1" : "0"); } catch {} };
  return [folded, setFolded] as const;
}

export function AgentsSide() {
  const { s, d } = useStore();
  const { agents, reloadSessions, pendingApprovals, pendingAsks } = useData();
  const waitingOnYou = pendingApprovals.length + pendingAsks.length; // approvals and the crew's asks, both on that page
  const { pick, current, profileFor } = useCrewPick();
  const [folded, setFolded] = useFolded();
  const LOCAL = locals();
  const unreadTotal = useUnreadTotal(), unreadOf = useUnreadOf();
  // the Crew's own pages come first, under the panel's name; in a project's scope its chats do, and these get a heading
  const scope = useScope();
  const pages = (
    <>
        {has("crewSearch") && <button className={`row ${s.crewMode === "search" ? "selected" : ""}`} title="Find a word in every crew chat (⌘⇧F)"
          onClick={() => { d({ type: "crewSearch" }); if (isPhone()) d({ type: "side", open: false }); }}>
          <Search size={13} /> <span>Search messages</span>
        </button>}
        <button className={`row ${s.crewMode === "roster" ? "selected" : ""}`} onClick={() => d({ type: "crew", mode: "roster" })}>
          <Users size={13} /> <span>Roster</span>
        </button>
        {has("usage") && <button className={`row ${s.crewMode === "usage" ? "selected" : ""}`} onClick={() => d({ type: "crew", mode: "usage" })}>
          <BarChart3 size={13} /> <span>AI Usage</span>
        </button>}
        {has("schedules") && <SchedulesRow />}
        {has("recap") && <button className={`row ${s.crewMode === "recap" ? "selected" : ""}`} title="Your year with your agents, as a short show you can share"
          onClick={() => { d({ type: "crew", mode: "recap" }); if (isPhone()) d({ type: "side", open: false }); }}>
          <PartyPopper size={13} /> <span>Year Recap</span>
        </button>}
        {has("skills") && <button className={`row ${s.crewMode === "skills" ? "selected" : ""}`} title="Each agent's skills: what they're for, how much they're used, which nobody has touched in a month"
          onClick={() => { d({ type: "crew", mode: "skills" }); if (isPhone()) d({ type: "side", open: false }); }}>
          <Sparkles size={13} /> <span>Skills</span>
        </button>}
        {has("approvals") && <button className={`row ${s.crewMode === "approvals" ? "selected" : ""}`} title="What an agent is waiting on you to OK, and what you answered before"
          onClick={() => { d({ type: "crew", mode: "approvals" }); if (isPhone()) d({ type: "side", open: false }); }}>
          <ShieldCheck size={13} /> <span>Approvals</span>
          {waitingOnYou > 0 && <span className="count must" title={`${waitingOnYou} waiting on you`}>{waitingOnYou}</span>}
        </button>}
    </>
  );
  return (
    <>
      {!scope && pages}
      <ProjectChatsSection />
      {scope && <SideSection id="crew.overview" label="All of Crew">{pages}</SideSection>}
      {has("channels") && !VIEW_ONLY && <ChannelsSection />}
      {has("rooms") && <SideSection id="crew.rooms" label="Rooms"
        right={<IconButton label="New room" icon={<Plus size={14} />} onClick={() => openRoom(d, "new")} />}>
        <RoomsList />
      </SideSection>}
      {ADDON_CREW_SIDE.map((S, i) => <S key={i} />)}
      <SideSection id="crew.fleet" label={SOLO ? "Your Agent" : "Agents"} right={<>
        {unreadTotal > 0 && !s.demo && !VIEW_ONLY && <button className="btn ghost sm crew-read-all" title={`Mark every agent's ${unreadTotal} unread ${unreadTotal === 1 ? "chat" : "chats"} read`}
          onClick={() => void markEverythingRead(d, undefined, undefined, (pid) => agents.find((a) => profileFor(a.id)?.id === pid)?.name ?? pid)}>Read all</button>}
      </>}>
        {agents.map((a) => {
          const p = profileFor(a.id);
          // right-click (or a long press): the agent's own things, and every chat of theirs read at once
          const menu = (e: React.MouseEvent) => {
            const items: MenuItem[] = [{ label: p ? `Chat with ${a.name}` : `${a.name}: details`, onClick: () => { pick(a); setFolded(false); } }];
            if (p) items.push({ label: "New chat", onClick: () => { d({ type: "comms", profile: p.id, session: null }); d({ type: "crew", mode: "chat" }); setFolded(false); } });
            if (p && !s.demo && !VIEW_ONLY) items.push("sep", { label: "Mark all read", hint: `every chat with ${a.name}`, disabled: !unreadOf(p.id), onClick: () => void markEverythingRead(d, p.id, a.name) });
            items.push("sep", { label: "Details", onClick: () => openAgent(d, a) });
            openMenu(e, items, a.name);
          };
          return (
            <Fragment key={a.id}>
              <button className={`row ${current === a.id ? "open" : ""}`} data-warm={p && current !== a.id ? `agent:${p.id}` : undefined} data-ctx="" onContextMenu={menu}
                onClick={() => (current === a.id ? setFolded(!folded) : (pick(a), setFolded(false)))}
                title={`${current === a.id ? (folded ? "Show chats" : "Hide chats") : p ? `Chat with ${a.name}` : `${a.name}: details`}\n${statusWhy(a)}`}>
                <StatusDot status={a.status} />
                <span className="ellipsis">{a.name}</span>
                {p && !p.ok ? <span className="count alert">no key</span>
                  : p ? <AgentRowCounts profile={p.id} name={a.name} status={STATUS_LABEL[a.status] ?? a.status} why={statusWhy(a)} />
                  : <span className="count" title={statusWhy(a)}>{STATUS_LABEL[a.status] ?? a.status}</span>}
                {p && (current === a.id && !folded ? <ChevronDown size={13} className="fold" /> : <ChevronRight size={13} className="fold" />)}
              </button>
              {current === a.id && !folded && <CommsSessions />}
            </Fragment>
          );
        })}
      </SideSection>
      {LOCAL.length > 0 && <SideSection id="crew.local" label="On This Computer">
        {LOCAL.map((a) => (
          <div key={a.id} className="row" role="button" tabIndex={0} onClick={() => openAgent(d, a)} style={{ cursor: "pointer" }}
            onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openAgent(d, a); } }}>
            <SquareTerminal size={13} />
            <span>{a.name}</span>
            <Button kind="ghost" size="sm" style={{ marginLeft: "auto" }} onClick={(e) => { e.stopPropagation(); newTerminal(d, reloadSessions, a.id); }}>Launch</Button>
          </div>
        ))}
      </SideSection>}
    </>
  );
}

// its own component: the failing count polls Schedules, which only happens while Schedules is on
function SchedulesRow() {
  const { s, d } = useStore();
  const failing = useFailingCount();
  return (
    <button className={`row ${s.crewMode === "schedules" ? "selected" : ""}`} title="Every cron job, timer and loop: what runs when, and where it goes"
      onClick={() => { d({ type: "crew", mode: "schedules" }); if (isPhone()) d({ type: "side", open: false }); }}>
      <CalendarClock size={13} /> <span>Schedules</span>
      {failing > 0 && <span className="count alert" title={`${failing} failing`}>{failing} failing</span>}
    </button>
  );
}

/** A computer and an iPad have the Crew page (src/views/crew/); a phone keeps its own Crew. */
export function AgentsMain() {
  return usePhone() ? <PhoneCrew /> : <CrewDesk />;
}
function PhoneCrew() {
  const { s, d } = useStore();
  // ⌘⇧F / Ctrl+Shift+F: search every crew conversation
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); d({ type: "crewSearch" }); } };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  if (s.crewMode === "search") return <CrewSearchMain />;
  if (s.crewMode === "chat") return <CommsMain />;
  if (s.crewMode === "room") return <RoomsMain />;
  if (s.crewMode === "channel") return <ChannelsMain />;
  const Panel = ADDON_CREW_PANELS[s.crewMode]; // an add-on's own Crew page
  return (
    <div className="flush-scroll" key={s.crewMode /* each section starts at the top */}>
      {Panel ? <Panel /> : s.crewMode === "usage" ? <UsageMain /> : s.crewMode === "recap" ? <RecapMain /> : s.crewMode === "schedules" ? <SchedulesMain /> : s.crewMode === "approvals" ? <ApprovalsMain /> : s.crewMode === "skills" ? <SkillsMain /> : <Roster />}
    </div>
  );
}

export function Roster() {
  const { d } = useStore();
  const { agents, agentsError, reloadSessions } = useData();
  const { pick } = useCrewPick();
  const LOCAL = locals();
  const keys = (go: () => void) => (e: React.KeyboardEvent) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); go(); } };
  const doing = (a: (typeof agents)[number]) => a.currentTask ?? (a.lastCompleted ? `Last: ${a.lastCompleted.title}` : a.role);
  return (
    <div className="page">
      <PageHead title="The Crew" help={SOLO ? `Chat with ${agents[0]?.name ?? Agent} here.` : "Pick anyone to chat with them."} />
      {agentsError && <div className="banner alert crew-down">Can't reach {SOLO ? Agent : "the agents"} right now. This is what came in last.<span className="help">{agentsError}</span></div>}
      {!agents.length && !agentsError && !STOCK && <EmptyLine>No agents yet.<span className="help">List yours under hermes.profiles in the server's config file; docs/INSTALL.md shows how.</span></EmptyLine>}
      {agents.length > 0 && <div className="panel">
        {agents.map((a) => (
          <div key={a.id} className="list-row crew-person" role="button" tabIndex={0} aria-label={`Chat with ${a.name}`} title={statusWhy(a)} onClick={() => pick(a)} onKeyDown={keys(() => pick(a))}>
            <Portrait id={a.id} name={a.name} working={a.status === "working"} />
            <div className="list-row-main">
              <div className="crew-person-name">{a.name} <StatusDot status={a.status} /></div>
              <div className="crew-person-line">{doing(a)}</div>
            </div>
            <span className="need-state">{a.status === "working" || a.status === "waiting" ? STATUS_LABEL[a.status] ?? a.status : ago(a.lastActive)}</span>
            <IconButton label={`About ${a.name}`} icon={<Info size={15} />} onClick={(e) => { e.stopPropagation(); openAgent(d, a); }} />
          </div>
        ))}
      </div>}

      {LOCAL.length > 0 && <Sec label="On This Computer" />}
      {LOCAL.length > 0 && <div className="panel">
        {LOCAL.map((a) => (
          <div key={a.id} className="list-row crew-person" role="button" tabIndex={0} aria-label={`${a.name}: details`} onClick={() => openAgent(d, a)} onKeyDown={keys(() => openAgent(d, a))}>
            <Portrait id={a.id} name={a.name} local />
            <div className="list-row-main">
              <div className="crew-person-name">{a.name}</div>
              <div className="crew-person-line">{a.blurb}</div>
            </div>
            <Button size="sm" onClick={(e) => { e.stopPropagation(); newTerminal(d, reloadSessions, a.id); }}>Launch</Button>
          </div>
        ))}
      </div>}
    </div>
  );
}

export function AgentTab({ id }: { id: string }) {
  const { d } = useStore();
  const { agents, config, reloadSessions } = useData();
  const [ws, setWs] = useState(0);
  const [more, setMore] = useState(false);
  const local = BUILDERS.find((x) => x.id === id && has("terminal"));
  const { pick, profileFor } = useCrewPick();

  if (local) {
    return (
      <div className="page">
        <div className="crew-about">
          <Portrait id={local.id} name={local.name} size="lg" local />
          <div className="crew-about-words">
            <PageHead title={local.name} sub={`${local.blurb}.`} />
            <div className="crew-launch">
              <select className="select" aria-label="Where it opens" value={ws} onChange={(e) => setWs(Number(e.target.value))}>
                {(config?.workspaces ?? []).map((w: any) => <option key={w.index} value={w.index}>{w.name}</option>)}
              </select>
              <Button kind="primary" icon={<SquareTerminal size={13} />} onClick={() => newTerminal(d, reloadSessions, local.id, { ws })}>Launch</Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const a = agents.find((x) => x.id === id);
  if (!a) return <Empty title="Agent Not Found">It may be offline or hidden in demo mode.</Empty>;
  const line = (label: string, v: React.ReactNode) => <><dt>{label}</dt><dd>{v}</dd></>;

  return (
    <div className="page">
      <div className="crew-about">
        <Portrait id={a.id} name={a.name} size="lg" working={a.status === "working"} />
        <div className="crew-about-words">
          <PageHead title={a.name}
            sub={<><StatusDot status={a.status} /> {a.currentTask ? `Working on ${a.currentTask}` : a.lastCompleted ? `${STATUS_LABEL[a.status] ?? a.status}. Last finished ${a.lastCompleted.title}, ${ago(a.lastCompleted.endedAt)}.` : STATUS_LABEL[a.status] ?? a.status}</>} />
          {profileFor(a.id) && !VIEW_ONLY && <div className="crew-launch"><Button kind="primary" icon={<MessagesSquare size={14} />} onClick={() => pick(a)}>{`Chat with ${a.name}`}</Button></div>}
          <FoldButton quiet open={more} onToggle={setMore} label="Details" />
          {more && <dl className="kv crew-kv">
            {line("Does", a.role)}
            {line("Seen", ago(a.lastActive))}
            {line("Running", `${a.activeSessions} chat${a.activeSessions === 1 ? "" : "s"} or job${a.activeSessions === 1 ? "" : "s"} right now`)}
            {line("Link", a.gateway === "active" ? "Connected" : `Gateway ${a.gateway}`)}
            {a.totalCost > 0 && line("Last 7 days", <span title="At OpenRouter's API prices (the low end), from AI Usage">{usd(a.totalCost)}+ at API prices</span>)}
          </dl>}
        </div>
      </div>

      {ADDON_AGENT.map((S, i) => <S key={i} id={a.id} />)}
    </div>
  );
}
