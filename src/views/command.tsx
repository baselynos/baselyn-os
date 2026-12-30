import { ArrowRight, ExternalLink, SquareTerminal } from "lucide-react";
import { rosterMode, useStore } from "../lib/store";
import { useData } from "../lib/data";
import { PageHead, Portrait, STATUS_LABEL, Sec, StatusDot } from "../components/ui";
import { ago, usd } from "../lib/format";
import { projectTab, thumbUrl } from "../lib/api";
import { useAssets } from "../lib/assets";
import { newTerminal } from "../lib/terminal";
import { JotBox } from "./jot";
import { fmtWhen } from "../lib/when";
import { ApprovalCards } from "./approvals";
import { AskCards } from "./asks";
import { SecretCards } from "./secret-card";
import { OvernightReview } from "./review";
import { NeedRow } from "../components/NeedRow";
import { useScope } from "../lib/projects";
import { OpenBuildChecks } from "./checks";
import { StartHere } from "./start-here";
import { Agent, has, OWNER, SOLO } from "../lib/instance";
import { needsAll, needsClear, useAddonError, useAddonNeeds } from "../lib/addon-hooks";
import { ADDON_UIS } from "../../addons/ui";
import { piece } from "../lib/pieces";

// a sign-out (server/signins.ts) is a "needs you": whatever uses that account fails until it's signed in again
const openSignins = (d: any) => { d({ type: "settingsPage", page: "signins" }); d({ type: "open", tab: { id: "view:settings", kind: "view", view: "settings", title: "Settings" } }); };
const sentence = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
const signedOut = (x: { id: string; name: string }) => `${x.name} ${x.id === "hermes" ? "isn't answering" : "is signed out"}`;
const ADDON_STATS = ADDON_UIS.flatMap((u) => (u.CommandStats ? [u.CommandStats] : [])); // an add-on's own numbers under Needs you


// a project's dashboard and School's list come with their own screens' pieces, only where they're shown
const ProjectDashboard = piece(() => import("./projects").then((m) => m.ProjectDashboard));
const ProjectCommandSide = piece(() => import("./projects").then((m) => m.ProjectCommandSide));
const SchoolDueSoon = piece(() => import("./school").then((m) => m.SchoolDueSoon), { quiet: true });

// Scoped to a project, Command is that project's dashboard (views/projects.tsx); otherwise the whole operation.
export function CommandSide() {
  const scope = useScope();
  return scope ? <ProjectCommandSide p={scope} /> : <GlobalSide />;
}
export function CommandMain() {
  const scope = useScope();
  return scope ? <ProjectDashboard p={scope} key={scope.id} /> : <GlobalMain />;
}

function GlobalSide() {
  const { d } = useStore();
  const { agents, projects, content, sessions, reloadSessions, config } = useData();
  const links: { label: string; url: string }[] = config?.links ?? [];
  const inFlight = projects.filter((p) => p.status !== "published");
  const statusLabel = (id: string) => content?.statuses.find((x) => x.id === id)?.label ?? id;
  return (
    <>
      {has("crew") && agents.length > 0 && <div className="side-section"><span className="label">{SOLO ? "Your Agent" : "Fleet"}</span></div>}
      {agents.map((a) => (
        <button key={a.id} className="row" onClick={() => d({ type: "open", tab: { id: `agent:${a.id}`, kind: "agent", view: "agents", title: a.name, payload: { id: a.id } } })}>
          <StatusDot status={a.status} />
          <span>{a.name}</span>
          <span className="count">{STATUS_LABEL[a.status] ?? a.status}</span>
        </button>
      ))}
      {has("content") && inFlight.length > 0 && <div className="side-section"><span className="label">In Production</span></div>}
      {has("content") && inFlight.map((p) => (
        <button key={p.id} className="row" onClick={() => d({ type: "open", tab: projectTab(p) })}>
          <span className="ellipsis">{p.title}</span>
          <span className="count">{statusLabel(p.status)}</span>
        </button>
      ))}
      {has("terminal") && <>
        <div className="side-section"><span className="label">Terminals</span>{sessions.length > 0 && <span className="count mono dim">{sessions.length}</span>}</div>
        <button className="row" onClick={() => newTerminal(d, reloadSessions, "claude")}><SquareTerminal size={13} /> Claude Code</button>
        <button className="row" onClick={() => newTerminal(d, reloadSessions, "codex")}><SquareTerminal size={13} /> Codex</button>
      </>}
      {links.length > 0 && <div className="side-section"><span className="label">Links</span></div>}
      {links.map((l) => (
        <a key={l.url} className="row" href={l.url} target="_blank" rel="noreferrer"><ExternalLink size={13} /> {l.label}</a>
      ))}
    </>
  );
}

function GlobalMain() {
  const { s, d } = useStore();
  const { agents, projects, content, spend, agentsError, overdue, pendingApprovals, pendingAsks, pendingSecrets, signinIssues } = useData();
  const addonNeeds = useAddonNeeds();
  const linkError = useAddonError();
  const all = needsAll();
  const needCount = pendingSecrets.length + pendingAsks.length + pendingApprovals.length + addonNeeds.length + overdue.length + signinIssues.length;
  const recent = useAssets("", { recursive: true, type: "image", limit: 6 });
  const now = new Date();
  const hour = now.getHours();
  const greet = hour < 12 ? "Morning" : hour < 18 ? "Afternoon" : "Evening";
  const working = agents.filter((a) => a.status === "working" || a.status === "waiting");
  // the video furthest along that isn't out yet
  const order = (content?.statuses ?? []).map((x) => x.id);
  const next = projects.filter((p) => p.status !== "published").sort((a, b) => order.indexOf(b.status) - order.indexOf(a.status))[0];
  const statusLabel = (id: string) => content?.statuses.find((x) => x.id === id)?.label ?? id;
  const latest = spend; // Command's AI spend card: server/ai-spend.ts summary()
  const gallery = has("library") ? "library" as const : "studio" as const;
  const left = has("crew"), right = (has("content") && !!next) || (has("usage") && !!latest?.available);

  return (
    <div className="page">
      <PageHead
        title={<>{greet}, {OWNER}.</>}
        sub={<>
          {needCount ? `${needCount} item${needCount > 1 ? "s need" : " needs"} you.` : "Nothing needs you right now."}{" "}
          {has("crew") && (SOLO ? (working.length ? <>{agents[0]?.name ?? Agent} is working on something.{" "}</> : null) : <>{working.length} agent{working.length === 1 ? "" : "s"} working.{" "}</>)}
          {next && has("content") ? `${next.code} is at ${statusLabel(next.status).toLowerCase()}.` : ""}
        </>} />

      {(agentsError || linkError) && !s.demo && (
        <div className="banner alert" style={{ marginBottom: 16 }}>
          <span>Can't reach {Agent} right now. This is what came in last.<span className="help">{agentsError ?? linkError}</span></span>
        </div>
      )}

      <StartHere />
      <Sec label={needCount ? `Needs You · ${needCount}` : "Needs You"} right={all ? <button className="btn ghost sm" onClick={() => all.open(d)}>{all.label} <ArrowRight size={12} /></button> : undefined} />
      <SecretCards />
      <AskCards />
      <ApprovalCards />
      {/* the list of the rest: shown when it has rows, or as the all-clear (the cards above are their own) */}
      {(!needCount || addonNeeds.length + overdue.length + signinIssues.length > 0) && <div className="needs">
        {signinIssues.map((x) => <NeedRow key={`signin:${x.id}`} tone="alert" title={signedOut(x)} meta={x.detail} onClick={() => openSignins(d)} />)}
        {overdue.slice(0, 5).map((r) => (
          <NeedRow key={r.id} tone={r.status === "failed" ? "alert" : "signal"} title={r.text || "Reminder"} state={r.status === "failed" ? "Not sent" : undefined} onClick={() => d({ type: "jotMode", mode: "remind" })}
            meta={`Due ${fmtWhen(r.dueAt)} · ${r.status === "sent" ? `${Agent} pinged you` : r.status === "failed" ? r.error ?? "not sent" : r.status === "retrying" ? "sending again shortly" : "sending…"}`} />
        ))}
        {addonNeeds.slice(0, 5).map((n) => <NeedRow key={n.key} tone={n.dot === "blocked" ? "alert" : "signal"} title={n.title} meta={n.meta} state={sentence(n.chip)} onClick={n.open} />)}
        {!needCount && <NeedRow tone="calm" title={needsClear() ?? "Nothing is waiting on you."} />}
      </div>}

      <OpenBuildChecks />
      {!s.demo && has("jot") && <>
        <Sec label="Quick Jot" right={<button className="btn ghost sm" onClick={() => d({ type: "jotMode", mode: "all" })}>Jot <ArrowRight size={12} /></button>} />
        <div className="panel panel-body quick-jot"><JotBox compact /></div>
      </>}

      {has("review") && <OvernightReview num="" />}

      {has("school") && <SchoolDueSoon num="" />}

      {ADDON_STATS.map((S, i) => <S key={i} />)}

      {(left || right) && <div className={`grid ${left && right ? "pair" : ""}`}>
        {left && <div className="side-twin">{/* (the side panel lists them while it's open) */}
          <Sec label={SOLO ? agents[0]?.name ?? Agent : "Fleet"} right={<button className="btn ghost sm" onClick={() => { d({ type: "crew", mode: rosterMode() }); d({ type: "view", view: "agents" }); }}>Roster <ArrowRight size={12} /></button>} />
          <div className="panel">
            {agents.map((a) => (
              <div key={a.id} className="fleet-row" onClick={() => d({ type: "open", tab: { id: `agent:${a.id}`, kind: "agent", view: "agents", title: a.name, payload: { id: a.id } } })}>
                <Portrait id={a.id} name={a.name} size="sm" />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}><b>{a.name}</b><StatusDot status={a.status} /></div>
                  <div className="what ellipsis">{a.currentTask ?? (a.lastCompleted ? `Last: ${a.lastCompleted.title}` : a.role)}</div>
                </div>
                <span className="mono dim">{ago(a.lastActive)}</span>
              </div>
            ))}
            {!agents.length && <div className="panel-body muted">{SOLO ? `${Agent} isn't answering yet.` : "No fleet data yet."}</div>}
          </div>
        </div>}
        {right && <div>
          {has("content") && next && <>
          <Sec label="Next Video" right={<button className="btn ghost sm" onClick={() => d({ type: "contentMode", mode: "today" })}>Content <ArrowRight size={12} /></button>} />
          <div className="needs">
            <NeedRow tone={next.blocker ? "alert" : "calm"} title={next.title} meta={next.nextAction || next.fields.outcome || undefined}
              state={next.blocker ? "Blocked" : statusLabel(next.status)} onClick={() => d({ type: "open", tab: projectTab(next) })} />
          </div>
          </>}

          {/* AI spend (server/ai-spend.ts): the same numbers as Mira's 8 AM report; an OS without her usage scripts has none */}
          {has("usage") && latest?.available && <>
          <Sec label="AI Spend, 7 Days" right={<button className="btn ghost sm" onClick={() => { d({ type: "crew", mode: "usage" }); d({ type: "view", view: "agents" }); }}>Details <ArrowRight size={12} /></button>} />
          <div className="panel panel-body">
            <div className="display cmd-big">{usd(latest.total.low)}–{usd(latest.total.high)}</div>
            <div className="muted">At API prices, not bills</div>
            {latest.quota?.weekly?.usedPercent != null && <div className="cmd-quota">
              <div>{latest.quota.weekly.usedPercent}% of the Codex week used</div>
              <div className="meter signal"><i style={{ width: `${Math.min(100, latest.quota.weekly.usedPercent)}%` }} /></div>
            </div>}
          </div>
          </>}
        </div>}
      </div>}

      {(has("library") || has("studio")) && recent.length > 0 && <>
      <Sec label="Latest Pictures"
        right={<button className="btn ghost sm" onClick={() => d({ type: "view", view: gallery })}>{has("library") ? "Library" : "Studio"} <ArrowRight size={12} /></button>} />
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 8 }}>
        {recent.map((a) => (
          <button key={a.path} className="tile" onClick={() => d({ type: "view", view: gallery })} style={{ aspectRatio: "1", overflow: "hidden" }}>
            <img src={thumbUrl(a.path, 360)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </button>
        ))}
      </div>
      </>}
    </div>
  );
}
