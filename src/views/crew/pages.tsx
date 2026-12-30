// What each Crew tab but Chats shows, by where the owner is (s.crewMode).
import { ADDON_UIS } from "../../../addons/ui";
import type { Shown } from "../../lib/addon-ui";
import { piece } from "../../lib/pieces";
import { useStore } from "../../lib/store";
import { ChannelsMain, ChannelsSection } from "../channels";
import { SchedulesMain } from "../schedules";
import { SkillsMain } from "../skills";
import { UsageMain } from "../usage";
import { AgentsMain, AgentsTabs } from "./agents";
import { tabOf } from "./tabs";
const OWN_TABS = ADDON_UIS.flatMap((u) => u.crew?.tabs ?? []).map((t) => t.id);
const ADDON_CREW_PANELS = Object.assign({}, ...ADDON_UIS.map((u) => u.crew?.panels ?? {})) as Record<string, Shown>;
const SavedMain = piece(() => import("./saved").then((m) => m.SavedMain));
const UpdatesMain = piece(() => import("./updates").then((m) => m.UpdatesMain));
const RecapMain = piece(() => import("../recap").then((m) => m.RecapMain)); // (its drawings are only fetched by who looks)

export function CrewTabPage({ onChats }: { onChats: (profile: string) => void }) {
  const mode = useStore().s.crewMode;
  // the channels themselves, with their list beside them: from Updates' menu, a notice or an old link
  if (mode === "channel") return <div className="crew-split"><aside className="crew-list ch"><div className="crew-rows"><ChannelsSection /></div></aside><div className="crew-pane"><ChannelsMain /></div></div>;
  const Panel = ADDON_CREW_PANELS[mode];
  return (
    <div className="flush-scroll">
      {tabOf(mode, OWN_TABS) === "agents" && <AgentsTabs />}
      {Panel ? <Panel /> : mode === "schedules" ? <SchedulesMain desk /> : mode === "saved" ? <SavedMain /> : mode === "updates" ? <UpdatesMain /> : mode === "usage" ? <UsageMain /> : mode === "recap" ? <RecapMain /> : mode === "skills" ? <SkillsMain /> : <AgentsMain onChats={onChats} />}
    </div>
  );
}
