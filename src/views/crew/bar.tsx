// The Crew page's one bar on a computer: its tabs, each agent's face, search, and New Chat. A face says how many of that
// agent's chats wait for the owner (amber) or have something new (blue), and a press shows only theirs. With one agent
// there are no faces. An add-on's own Crew tab comes after the line (AddonUi crew.tabs).
import { useState, type ReactNode } from "react";
import { PanelLeftOpen, Plus, Search } from "lucide-react";
import { Button, IconButton, Menu, TabCountChip, type TabCount } from "../../components/ui";
import { useStripFade } from "../../components/strip-fade";
import { has } from "../../lib/instance";
import { Face } from "./list";

export type BarTab = { id: string; label: string; icon: ReactNode; title?: string; warm?: string; addon?: boolean } & TabCount;
export type BarFace = { profile: string; name: string; needs: number; news: number; working: boolean };
const say = (f: BarFace) => [f.needs ? `${f.needs} ${f.needs === 1 ? "chat needs" : "chats need"} you` : null, f.news ? `${f.news} new` : null].filter(Boolean).join(", ");

export function CrewBar({ tabs, tab, onTab, faces, only, onFace, onSearch, onNew, quietNew, showList }: {
  tabs: BarTab[]; tab: string; onTab: (id: string) => void; faces: BarFace[]; only: string | null; onFace: (profile: string | null) => void;
  onSearch: () => void; onNew: () => void; /** the page has a yellow button of its own already (a chat's Send, an approval's OK) */ quietNew: boolean; /** the list is hidden: how to bring it back */ showList: (() => void) | null;
}) {
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  useStripFade(strip);
  const picked = faces.find((f) => f.profile === only) ?? null;
  return (
    <header className="crew-bar">
      {showList && <IconButton size="lg" label="Show chats" title="Show chats (⌘B)" icon={<PanelLeftOpen size={16} />} onClick={showList} />}
      <div className="area-tabs crew-strip" role="group" aria-label="Crew" ref={setStrip}>
        {tabs.map((t, i) => (
          <button key={t.id} className={`${t.id === tab ? "on" : ""} ${t.addon && !tabs[i - 1]?.addon ? "first-addon" : ""}`} aria-pressed={t.id === tab} title={t.title} onClick={() => onTab(t.id)}>
            <span className="crew-tab-icon" aria-hidden>{t.icon}</span><span>{t.label}</span><TabCountChip count={t.count} countLabel={t.countLabel} countNew={t.countNew} />
          </button>
        ))}
      </div>
      <span className="grow" />
      {faces.length > 1 && <div className="crew-faces" role="group" aria-label="Show one agent's chats">
        {faces.map((f) => (
          <button key={f.profile} className={`crew-face-pick ${only && only !== f.profile ? "off" : ""}`} aria-pressed={only === f.profile}
            aria-label={[only === f.profile ? `Showing only ${f.name}'s chats` : `Only ${f.name}'s chats`, say(f)].filter(Boolean).join(": ")}
            title={[only === f.profile ? "Show everyone's chats" : `Only ${f.name}'s chats`, say(f)].filter(Boolean).join("\n")} onClick={() => onFace(only === f.profile ? null : f.profile)}>
            <Face profile={f.profile} name={f.name} working={f.working} ring={only === f.profile} />
            {(f.needs > 0 || f.news > 0) && <span className={`crew-face-count ${f.needs ? "needs" : "news"}`} aria-hidden>{f.needs || f.news}</span>}
          </button>
        ))}
      </div>}
      {faces.length > 1 && <Menu className="crew-who" caret kind="ghost" label="Whose chats to show" text={picked?.name ?? "Everyone"} align="end"
        items={() => [{ label: "Everyone", on: !only, onClick: () => onFace(null) }, "sep", ...faces.map((f) => ({ label: f.name, on: only === f.profile, hint: say(f) || undefined, onClick: () => onFace(f.profile) }))]} />}
      {has("crewSearch") && <IconButton size="lg" label="Search every chat" title="Search every chat (⌘⇧F)" icon={<Search size={16} />} onClick={onSearch} />}
      <Button className="crew-new" kind={quietNew ? "default" : "primary"} icon={<Plus size={16} />} onClick={onNew}><span className="crew-new-word">New Chat</span></Button>
    </header>
  );
}
