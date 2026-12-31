// Crew on a computer: one bar of tabs over the page, and under Chats every
// agent's chats at the left, sorted by what they need, with the one that's open at the right. The page has the whole
// width: the shell draws no side panel here (src/App.tsx), and ⌘B hides the list instead. A phone keeps its own Crew
// (src/views/agents.tsx). With one agent it's the same page without the faces.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Bot, CalendarClock, MessagesSquare, Newspaper } from "lucide-react";
import { Resizer } from "../../shell/Resizer";
import { useChatMarks } from "../../lib/chat-marks";
import { useCrewList } from "../../lib/crew-list";
import { chatsIn, faceCounts, sections, type SectionId, type Waiting } from "../../lib/crew-sections";
import { useData } from "../../lib/data";
import { ADDON_UIS } from "../../../addons/ui";
import { has, SOLO, VIEW_ONLY } from "../../lib/instance";
import { useProjects } from "../../lib/projects";
import { crewOn, useStore, type CrewMode } from "../../lib/store";
import { agentId, CommsMain, useProfiles } from "../comms";
import { CrewSearchMain } from "../crew-search";
import { RoomsMain, useRooms } from "../rooms";
import { ApprovalsMain } from "../approvals";
import { useWrongCount } from "../schedules";
import { useChannels } from "../../lib/channels-data";
import { CrewBar, type BarTab } from "./bar";
import { CrewList } from "./list";
import { CrewTabPage } from "./pages";
import { HOME, tabOf, type CoreTab } from "./tabs";
import "./crew.css";

const WIDTH = "bwos.crew.list", LEAST = 280, MOST = 520, USUAL = 372;
const saved = () => { try { const n = Number(localStorage.getItem(WIDTH)); return n >= LEAST && n <= MOST ? n : USUAL; } catch { return USUAL; } };
let lastOnly: string | null = null; // whose chats were shown: kept while the OS is open, so coming back to Crew is the same list

export function CrewDesk() {
  const { s, d } = useStore();
  const prof = useProfiles();
  const { agents, pendingApprovals, pendingAsks, pendingSecrets } = useData();
  const { chats: projectChats, chatsLoaded, loaded: projectsLoaded, error: projectsError, scope, reload: reloadProjects } = useProjects();
  const marks = useChatMarks().chats;
  const { chats, away, loaded, error, reload } = useCrewList();
  const { rooms } = useRooms();
  const [only, setOnly] = useState<string | null>(lastOnly);
  const [width, setWidth] = useState(saved);
  const [hold, setHold] = useState<{ key: string; section: SectionId } | null>(null);
  useEffect(() => { lastOnly = only; }, [only]);

  // Crew's home on a computer is the list with a new chat ready to type in
  useLayoutEffect(() => { if (s.crewMode === "roster") { d({ type: "comms", session: null }); d({ type: "crew", mode: "chat" }); } }, [s.crewMode]);

  const people = useMemo(() => (prof?.profiles ?? []).filter((p) => p.ok), [prof]);
  const nameOf = useCallback((id: string) => prof?.profiles.find((p) => p.id === id)?.name ?? agents.find((a) => a.id === agentId(id) || a.id === id)?.name ?? id, [prof, agents]);
  // (one asked in a chat that's on the list is that chat, under Needs You: never a second line for the same thing)
  const listed = useMemo(() => new Set((chats ?? []).map((c) => `${c.profile}/${c.id}`)), [chats]);
  const waiting = useMemo<Waiting[]>(() => [
    ...pendingApprovals.filter((a) => !a.chat?.session || !listed.has(`${a.chat.profile}/${a.chat.session}`)).map((a) => ({ id: `ap-${a.id}`, agent: a.agent, agentId: a.agentId, profile: people.find((p) => agentId(p.id) === a.agentId)?.id ?? null, title: a.title, what: "go", at: a.created })),
    ...pendingAsks.map((a) => ({ id: `ask-${a.id}`, agent: a.agent, agentId: a.agentId, profile: a.profile, title: a.title, what: a.kind, at: Date.parse(a.created) || 0 })),
    ...pendingSecrets.map((a) => ({ id: `key-${a.id}`, agent: a.agent, agentId: a.agent.toLowerCase(), profile: a.profile, title: a.name, what: "key", at: Date.parse(a.created) || 0 })),
  ], [pendingApprovals, pendingAsks, pendingSecrets, people, listed]);
  // the OS on one project: its chats only, by every id a long chat has had. While which are its isn't known yet the list
  // is still loading: never everybody's, with a Mark All Read that would reach them all
  const on = scope?.id ?? (has("projects") && (!projectsLoaded || projectsError) ? s.project : null), sorted = !on || chatsLoaded;
  const project = useMemo(() => (on ? { id: on, chats: chatsIn(projectChats, on) } : null), [on, projectChats]);
  const from = { chats, marks, rooms: has("rooms") ? rooms : [], waiting, project, hold };
  const everyone = useMemo(() => sections(from), [chats, marks, rooms, waiting, project, hold]);
  const shown = useMemo(() => (only ? sections({ ...from, only }) : everyone), [everyone, only]);
  const counts = useMemo(() => faceCounts(everyone), [everyone]);

  const tabs = useTabs(everyone.needs.length), addonIds = tabs.filter((t) => t.addon).map((t) => t.id), tab = tabOf(s.crewMode, addonIds);
  // (a tab pressed again goes back to its first page: Agents from Skills, Updates from a channel)
  const go = (id: string) => { const home = (HOME[id as CoreTab] ?? id) as typeof s.crewMode; if (s.crewMode !== home) d({ type: "crew", mode: home }); };
  const chatOpen = s.crewMode === "chat" || s.crewMode === "roster", newOpen = chatOpen && !s.commsSession;
  const fresh = (profile = s.commsProfile) => { d({ type: "comms", profile, session: null }); d({ type: "crew", mode: "chat" }); };

  // ⌘⇧F / Ctrl+Shift+F: search every crew chat
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); d({ type: "crewSearch" }); } };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  const pick = useRef<((profile: string) => void) | null>(null); // the open new chat's own way of changing who it goes to (its words and its project go along)
  const resize = (w: number) => { setWidth(w); try { localStorage.setItem(WIDTH, String(w)); } catch {} };
  return (
    <div className="crew">
      <CrewBar tabs={tabs} tab={tab} onTab={go} only={only} quietNew={tab === "chats"}
        faces={SOLO ? [] : people.map((p) => ({ profile: p.id, name: p.name, needs: counts[p.id]?.needs ?? 0, news: counts[p.id]?.news ?? 0, working: agents.find((a) => a.id === agentId(p.id))?.status === "working" }))}
        onFace={(p) => { setOnly(p); if (p && newOpen) pick.current?.(p); if (tab !== "chats") go("chats"); }}
        onSearch={() => d({ type: "crewSearch" })} onNew={() => fresh(only ?? s.commsProfile)}
        showList={tab === "chats" && !s.sideOpen ? () => d({ type: "side", open: true }) : null} />
      {tab === "chats" ? (
        <div className={`crew-split ${s.sideOpen ? "" : "alone"}`} style={{ ["--crew-list-w" as string]: `${width}px` }}>
          {s.sideOpen && <aside className="crew-list" aria-label="Chats">
            <CrewList shown={shown} scoped={!!project} loaded={(loaded && sorted) || VIEW_ONLY} error={error ?? (sorted ? null : projectsError)} away={away} only={only} nameOf={nameOf} reload={reload} retry={() => { void reload(); if (!sorted) void reloadProjects(); }} onOpen={(key, section) => setHold({ key, section })} />
            <Resizer dir="v" value={width} min={LEAST} max={MOST} onChange={resize} />
          </aside>}
          <section className="crew-pane">
            {s.crewMode === "search" ? <CrewSearchMain /> : s.crewMode === "room" ? <RoomsMain />
              : s.crewMode === "approvals" ? <div className="flush-scroll"><ApprovalsMain /></div> : <CommsMain desk pick={pick} />}
          </section>
        </div>
      ) : <CrewTabPage key={s.crewMode /* each page starts at its top */} onChats={(p) => { setOnly(SOLO ? null : p); go("chats"); }} />}
    </div>
  );
}

const ADDON_TABS = ADDON_UIS.flatMap((u) => u.crew?.tabs ?? []), NO_COUNT = () => ({ count: 0, label: "" }); // (fixed when the page is built, so each one's hook is always asked in the same place)
function useTabs(needs: number): BarTab[] {
  const wrong = useWrongCount(has("schedules")); // (nothing is asked with Schedules off)
  const asked = useChannels().data?.postsNeedYou ?? 0;
  const theirs = ADDON_TABS.map((t) => { const n = (t.useCount ?? NO_COUNT)(); return { id: t.id, label: t.label, icon: t.icon, addon: true, count: n.count, countLabel: n.label }; });
  const icon = { size: 16, strokeWidth: 1.9 } as const;
  return [
    { id: "chats", label: "Chats", icon: <MessagesSquare {...icon} />, count: needs, countNew: true, countLabel: `${needs} ${needs === 1 ? "needs" : "need"} you` },
    ...(has("schedules") ? [{ id: "schedules", label: "Schedules", icon: <CalendarClock {...icon} />, count: wrong, countLabel: `${wrong} ${wrong === 1 ? "needs" : "need"} a look` }] : []),
    ...(has("content") ? [{ id: "saved", label: "Saved", icon: <Bookmark {...icon} /> }] : []),
    ...(has("channels") && !VIEW_ONLY ? [{ id: "updates", label: "Updates", icon: <Newspaper {...icon} />, count: asked, countNew: true, countLabel: `${asked} ${asked === 1 ? "needs" : "need"} you` }] : []),
    { id: "agents", label: "Agents", icon: <Bot {...icon} /> },
    ...theirs.filter((t) => crewOn(t.id as CrewMode)),
  ];
}
