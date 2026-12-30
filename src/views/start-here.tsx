// Start Here: what a new owner can do first, at the top of Command until they hide it (server/onboarding.ts `start`, set
// by the one-command setup). Each row opens the real thing.
import { ArrowRight, LayoutGrid, MessagesSquare, Smartphone } from "lucide-react";
import { Sec } from "../components/ui";
import { post } from "../lib/api";
import { useData } from "../lib/data";
import { openNewProject } from "../lib/go-to";
import { Agent, has, INSTANCE, ME, SOLO } from "../lib/instance";
import { ProjectsIcon, useProjects } from "../lib/projects";
import { setStartHere, useStartHere } from "../lib/start-here";
import { useStore } from "../lib/store";
import { openOnboarding } from "../shell/Onboarding";

export function StartHere() {
  const { s, d } = useStore();
  const { agents } = useData(), { projects } = useProjects();
  if (!useStartHere() || s.demo || ME.role !== "owner") return null;
  const hello = () => {
    if (SOLO) d({ type: "comms", profile: INSTANCE.agentProfile, session: null });
    d({ type: "crew", mode: SOLO ? "chat" : "roster" });
    d({ type: "view", view: "agents" });
  };
  const phones = () => { d({ type: "settingsPage", page: "phones" }); d({ type: "open", tab: { id: "view:settings", kind: "view", view: "settings", title: "Settings" } }); };
  const rows = [
    has("crew") && agents.length > 0 && { title: SOLO ? `Say Hello to ${agents[0]?.name ?? Agent}` : "Say Hello to Your Agents", line: "Open a chat and ask anything.", Icon: MessagesSquare, go: hello },
    has("projects") && !projects.length && { title: "Make Your First Project", line: "Its files, tasks and chats stay together.", Icon: ProjectsIcon, go: () => openNewProject("mine") },
    has("appLine") && { title: "Connect Your Phone", line: "Scan a code with the Baselyn app.", Icon: Smartphone, go: phones },
    { title: "Choose What You See", line: "Pick what you’ll use the OS for. The rest stays out of the way.", Icon: LayoutGrid, go: openOnboarding },
  ].filter((x) => !!x);
  const hide = () => { setStartHere(false); void post("/os/api/onboarding/skip", {}).catch(() => {}); };
  return <>
    <Sec label="Start Here" right={<button className="btn ghost sm" onClick={hide}>Hide</button>} />
    <div className="panel">
      {rows.map((r) => (
        <button key={r.title} type="button" className="list-row" onClick={r.go}>
          <r.Icon size={18} aria-hidden />
          <span className="list-row-main"><span className="list-row-title">{r.title}</span><span className="list-row-meta">{r.line}</span></span>
          <ArrowRight size={14} className="muted" aria-hidden />
        </button>
      ))}
    </div>
  </>;
}
