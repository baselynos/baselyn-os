// Crew → Skills (server/skills.ts): each agent's skills as Hermes keeps them: what each is for, how often it's used and
// when it last was, which nobody has used in a month, which are archived, and what Hermes' curator last did. Read-only:
// archiving and pinning are Hermes' (`hermes curator`), so "Ask <agent>" hands the agent a note to look at its unused
// skills and say which it would archive (it archives nothing until the owner says so in that chat).
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ListFilter, Search } from "lucide-react";
import { api } from "../lib/api";
import { usePoll } from "../lib/data";
import { has } from "../lib/instance";
import { useStore } from "../lib/store";
import { Button, Empty, Loading, Menu, PageHead, Portrait } from "../components/ui";
import { ago } from "../lib/format";
import { agentId } from "./comms";
import "./skills.css";

type Skill = { name: string; description: string; category: string; uses: number; views: number; lastUsedAt: string | null; createdAt: string | null; state: "active" | "stale" | "archived"; pinned: boolean; bundled: boolean };
type Curator = { lastRunAt: string | null; summary: string | null; paused: boolean; runs: number };
type Summary = { profile: string; name: string; total: number; unused: number; used: number; curator: Curator | null };
type One = Summary & { skills: Skill[]; unusedDays: number; unusedNames: string[] };
type Filter = "all" | "unused" | "archived";
const HELP = "What each agent knows how to do, and when it last did it. You can only look here: an agent's skills are archived or pinned by asking the agent.";

export function SkillsMain() {
  const { s, d } = useStore();
  const list = usePoll<{ agents: Summary[]; unusedDays: number }>("/os/api/skills", 5 * 60_000, has("skills"));
  const agents = list.data?.agents ?? [];
  const [pick, setPick] = useState<string | null>(null);
  const profile = pick ?? (agents.some((a) => a.profile === s.commsProfile) ? s.commsProfile : agents[0]?.profile ?? null);
  const [one, setOne] = useState<One | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!profile) return;
    let live = true;
    setErr(null); setOpen(null);
    api<One>(`/os/api/skills/${encodeURIComponent(profile)}`).then((v) => live && setOne(v)).catch((e) => live && setErr(e.message));
    return () => { live = false; };
  }, [profile]);
  const unused = useMemo(() => new Set(one?.unusedNames ?? []), [one]);
  const words = q.trim().toLowerCase();
  const shown = (one?.skills ?? []).filter((k) => (filter === "all" ? k.state !== "archived" : filter === "archived" ? k.state === "archived" : unused.has(k.name))
    && (!words || `${k.name} ${k.description} ${k.category}`.toLowerCase().includes(words)));
  if (list.error && !agents.length) return <div className="page"><PageHead title="Skills" help={HELP} /><div className="banner alert" role="alert"><span className="grow">Couldn't load the skills.</span><Button size="sm" onClick={() => list.reload()}>Try again</Button></div></div>;
  if (list.data && !agents.length) return <div className="page"><PageHead title="Skills" help={HELP} /><Empty title="No skills yet">None of your agents has learned one here.</Empty></div>;
  const askAbout = () => one && d({ type: "crewDraft", profile: one.profile, send: false, text:
    `Crew → Skills says ${one.unusedNames.length} of your skills haven't been used in ${one.unusedDays} days: ${one.unusedNames.slice(0, 20).join(", ")}${one.unusedNames.length > 20 ? ", …" : ""}.\n\nWhich would you archive, which are worth keeping, and are any two doing the same job? Archive nothing yet.` });
  const NAME: Record<Filter, string> = { all: "In use", unused: `Unused for ${one?.unusedDays ?? 30} days`, archived: "Archived" };
  const COUNT: Record<Filter, number> = { all: one?.total ?? 0, unused: one?.unusedNames.length ?? 0, archived: one?.skills.filter((k) => k.state === "archived").length ?? 0 };
  const cur = one?.curator;
  return (
    <div className="page skills-page">
      <PageHead title="Skills"
        help={<>{HELP}{cur && !cur.paused && <><br />{one!.name}'s skills were last looked over {cur.lastRunAt ? ago(cur.lastRunAt) : "never"}{cur.summary ? `: ${cur.summary}` : ""}.</>}</>}
        actions={one && one.unusedNames.length > 0 && has("crew") ? <Button onClick={askAbout} title={`Opens a chat with ${one.name} with a note in the box; nothing is sent until you send it`}>Ask {one.name} about {one.unusedNames.length} unused</Button> : undefined} />
      {!list.data && !list.error && <Loading label="Reading the skills…" />}
      {agents.length > 0 && <div className="skills-find">
        {agents.length > 1 && <Menu label="Whose skills" text={<>{agents.find((a) => a.profile === profile)?.name ?? "Pick an agent"} <ChevronDown size={12} aria-hidden /></>}
          icon={profile ? <Portrait id={agentId(profile)} name={agents.find((a) => a.profile === profile)?.name ?? ""} size="sm" /> : undefined}
          items={agents.map((a) => ({ label: a.name, on: a.profile === profile, hint: a.unused ? `${a.unused} unused` : undefined, onClick: () => { setPick(a.profile); setFilter("all"); } }))} />}
        <label className="search-field skills-search"><Search size={14} aria-hidden /><input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search skills" /></label>
        <Menu label="Which skills" icon={<ListFilter size={14} />} align="end" pressed={filter !== "all"} text={filter === "all" ? "Filter" : NAME[filter]}
          items={(["all", "unused", "archived"] as Filter[]).map((f) => ({ label: NAME[f], on: filter === f, hint: String(COUNT[f]), onClick: () => setFilter(f) }))} />
      </div>}
      {err && <div className="banner alert" role="alert">Couldn't load {agents.find((a) => a.profile === profile)?.name ?? "that agent"}'s skills.</div>}
      {cur?.paused && <div className="banner">Looking over {one!.name}'s skills is paused.</div>}
      {one && !shown.length && (words ? <Empty title="No matches" action={<Button onClick={() => { setQ(""); setFilter("all"); }}>Show everything</Button>} />
        : <Empty title={filter === "unused" ? "Nothing unused" : filter === "archived" ? "Nothing archived" : "No skills yet"}>{filter === "unused" ? `${one.name} used every skill in the last ${one.unusedDays} days.` : undefined}</Empty>)}
      {one && shown.length > 0 && <div className="panel">
        {shown.map((k) => (
          <div key={k.name} className="skill">
            <button type="button" className="list-row" aria-expanded={open === k.name} onClick={() => setOpen(open === k.name ? null : k.name)}>
              <span className="list-row-main">
                <span className="list-row-title">{k.name}</span>
                {k.description && open !== k.name && <span className="list-row-meta ellipsis">{k.description}</span>}
              </span>
              <span className="need-state">{k.state === "archived" ? "Archived" : k.lastUsedAt ? ago(k.lastUsedAt) : "Never used"}</span>
            </button>
            {open === k.name && <div className="skill-more">
              {k.description && <p>{k.description}</p>}
              <p className="skill-facts">{[`Used ${k.uses.toLocaleString()} ${k.uses === 1 ? "time" : "times"}`, k.createdAt && `added ${new Date(k.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`,
                k.pinned && "pinned, so it's kept", k.bundled && "came with the agent", k.state === "stale" && "marked to archive if nobody uses it"].filter(Boolean).join(" · ")}</p>
            </div>}
          </div>
        ))}
      </div>}
    </div>
  );
}
