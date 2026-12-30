// Crew → Agents: who works for you, what each one does and last said, and how to get another. Setting one up is a job for
// the agent already here: the page types the request into a new chat, and nothing goes until the owner sends it (the
// steps an agent follows are docs/ADD-AN-AGENT.md). Skills, AI Usage and the rest are tabs of this page (AgentsTabs).
import type { ReactNode } from "react";
import { Camera, MoreHorizontal, Plus, Search, ShieldCheck, Wrench } from "lucide-react";
import { ADDON_UIS } from "../../../addons/ui";
import { Button, EmptyLine, IconButton, Loading, PageHead, Portrait, Sec, STATUS_LABEL, StatusDot, Tabs } from "../../components/ui";
import { openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { useCrewList } from "../../lib/crew-list";
import { useData, usePoll } from "../../lib/data";
import { agentId, has, SOLO, VIEW_ONLY } from "../../lib/instance";
import { crewOn, useStore, type CrewMode } from "../../lib/store";
import { newTerminal } from "../../lib/terminal";
import { locals, openAgent } from "../agents";
import { useProfiles } from "../comms";
import { useSchedules } from "../schedules";
import { tabName } from "./tabs";

/** The pages under Agents, as tabs over each of them: the agents, their skills, what they cost, the year, and an add-on's
 *  own Crew page that has no tab on the bar. One page alone shows no tabs. */
export function AgentsTabs() {
  const { s, d } = useStore();
  const own = ADDON_UIS.flatMap((u) => (u.crew?.tabs ?? []).map((t) => t.id)), theirs = ADDON_UIS.flatMap((u) => Object.keys(u.crew?.panels ?? {})).filter((id) => !own.includes(id));
  const { agents } = useData();
  const pages = (["agents", "skills", "usage", "recap", ...theirs] as CrewMode[]).filter(crewOn);
  if (pages.length < 2) return null;
  return <div className="ag-strip"><Tabs flush label="Agents" value={s.crewMode} onChange={(mode) => d({ type: "crew", mode })} items={pages.map((id) => ({ id, label: id === "agents" ? (SOLO ? agents[0]?.name ?? "About" : "Everyone") : tabName(id) }))} /></div>;
}

const KINDS: { name: string; does: string; icon: ReactNode }[] = [
  { name: "Researcher", does: "Looks things up, compares, and shows where it came from.", icon: <Search size={18} /> },
  { name: "Creator", does: "Posts, captions, pictures and what to film next.", icon: <Camera size={18} /> },
  { name: "Builder", does: "Websites, fixes and tests, with proof before it's live.", icon: <Wrench size={18} /> },
  { name: "Lookout", does: "Keeps an eye on sites, sign-ins and bills. Quiet until something's wrong.", icon: <ShieldCheck size={18} /> },
];
const many = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;

export function AgentsMain({ onChats }: { /** show only this agent's chats */ onChats: (profile: string) => void }) {
  const { d } = useStore();
  const { agents, agentsError, reloadSessions } = useData();
  const prof = useProfiles();
  const { chats, away, loaded } = useCrewList();
  const { data: jobs } = useSchedules(false, has("schedules"));
  const skills = usePoll<{ agents: { profile: string; total: number }[] }>("/os/api/skills", 5 * 60_000, has("skills")).data;
  const people = prof?.profiles ?? [], lead = people[0], LOCAL = locals();
  // everyone the OS can talk to, then anyone it only knows of
  const list = [...people.map((p) => ({ profile: p.id as string | null, id: agentId(p.id), name: p.name })), ...agents.filter((a) => !people.some((p) => agentId(p.id) === a.id)).map((a) => ({ profile: null, id: a.id, name: a.name }))];

  const ask = (profile: string, text: string) => d({ type: "crewDraft", profile, text });
  const add = (kind?: (typeof KINDS)[number]) => lead && ask(lead.id, `Set up a new agent for me.\n\nName: ${kind?.name ?? ""}\nWhat it does: ${kind?.does ?? ""}\nHow it talks: \n\nThe steps are in this OS's docs (docs.get, "add-an-agent"). Check with me before anything restarts.`);
  return (
    <div className="page ag-page">
      <PageHead title={list.length === 1 ? "Your Agent" : "Your Agents"} help="Who works for you and what they last said. Press one to see their chats." />
      {agentsError && <div className="banner alert">Your agents can't be reached right now. This is what came in last.</div>}
      {!prof /* (who has chats to show isn't known yet) */ ? <Loading label="Loading your agents…" /> : !list.length ? <EmptyLine>No agents yet.<span className="help">List yours under hermes.profiles in the server's config file; docs/INSTALL.md shows how.</span></EmptyLine> : (
        <div className="ag-cards">
          {list.map(({ profile, id, name }) => {
            const a = agents.find((x) => x.id === id), last = profile ? chats.filter((c) => c.profile === profile && !c.own && !c.mine && c.line).sort((x, y) => (y.lastActivity ?? 0) - (x.lastActivity ?? 0))[0] : undefined;
            const known = skills?.agents.find((x) => x.profile === profile)?.total ?? 0, runs = jobs?.items.filter((i) => i.source === "hermes" && (i.profile ?? "default") === profile && i.state === "active").length ?? 0;
            const fresh = !!profile && loaded && !away.includes(profile) && !chats.some((c) => c.profile === profile && !c.own);
            const busy = !!a && !["online", "available"].includes(a.status); // (idle says nothing)
            const open = () => (profile ? onChats(profile) : a && openAgent(d, a));
            const more: MenuItem[] = [
              ...(profile && !VIEW_ONLY ? [{ label: "New Chat", onClick: () => { d({ type: "comms", profile, session: null }); d({ type: "crew", mode: "chat" }); } }, { label: "Change What They Do", onClick: () => ask(profile, "I want to change how you work. From now on: ") }, "sep" as const] : []),
              ...(has("skills") ? [{ label: "Skills", onClick: () => d({ type: "crew", mode: "skills" }) }] : []),
              ...(has("schedules") ? [{ label: "Schedules", onClick: () => d({ type: "crew", mode: "schedules" }) }] : []),
              ...(a ? [{ label: "Details", onClick: () => openAgent(d, a) }] : []),
            ];
            return (
              <div key={id} className="ag-card row-hover">
                <button type="button" className="ag-open" aria-label={profile ? `${name}'s chats` : `About ${name}`} onClick={open}>
                  <span className="ag-top"><Portrait id={id} name={name} working={a?.status === "working"} /><span className="ag-who"><span className="ag-name">{name}{busy && <StatusDot status={a!.status} />}</span><span className="ag-role">{[busy && STATUS_LABEL[a!.status], a?.role === "Hermes agent" ? "" : a?.role].filter(Boolean).join(" · ")}</span></span></span>
                  <span className="ag-last">{last?.line ? `“${last.line}”` : fresh ? "No chats yet" : ""}</span>
                  <span className="ag-facts">{[known && many(known, "skill"), runs && many(runs, "schedule")].filter(Boolean).join(" · ")}</span>
                </button>
                <IconButton className="ag-more" label={`More for ${name}`} aria-haspopup="menu" icon={<MoreHorizontal size={16} />} onClick={(e) => openMenuFrom(e.currentTarget, more, name, "end")} />
              </div>
            );
          })}
        </div>
      )}
      {lead && !VIEW_ONLY && <section className="ag-add">
        <Sec label="Add Another" help={`${lead.name} sets it up. Press one and the request is typed for you: change any of it, then send.`} right={<Button icon={<Plus size={14} />} onClick={() => add()}>Make Your Own</Button>} />
        <div className="ag-kinds">
          {KINDS.map((k) => (
            <button key={k.name} type="button" className="ag-kind" onClick={() => add(k)}>
              <span className="ag-kind-icon" aria-hidden>{k.icon}</span>
              <span><span className="ag-kind-name">{k.name}</span><span className="ag-kind-does">{k.does}</span></span>
              <Plus size={16} className="ag-kind-plus" aria-hidden />
            </button>
          ))}
        </div>
      </section>}
      {LOCAL.length > 0 && <section className="ag-add">
        <Sec label="On This Computer" help="Coding agents you run yourself, in a terminal." />
        <div className="ag-locals">
          {LOCAL.map((a) => <button key={a.id} type="button" className="ag-kind" onClick={() => newTerminal(d, reloadSessions, a.id)}>
            <Portrait id={a.id} name={a.name} local /><span><span className="ag-kind-name">{a.name}</span><span className="ag-kind-does">{a.blurb}</span></span></button>)}
        </div>
      </section>}
    </div>
  );
}
