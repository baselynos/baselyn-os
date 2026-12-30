// The Crew page's tabs on a computer and what each one shows (s.crewMode has the finer place: a chat, a room, Skills…).
// An add-on's Crew page is a tab of its own when it asks for one (AddonUi crew.tabs), else it's under Agents.
import type { CrewMode } from "../../lib/store";

export type CoreTab = "chats" | "schedules" | "saved" | "updates" | "agents";
const OF: Partial<Record<CrewMode, CoreTab>> = {
  roster: "chats", chat: "chats", room: "chats", search: "chats", approvals: "chats",
  schedules: "schedules", saved: "saved", updates: "updates", channel: "updates", agents: "agents", skills: "agents", usage: "agents", recap: "agents",
};
/** The tab a place belongs to: a core one, an add-on's own (by its mode), or Agents for an add-on's page without one. */
export const tabOf = (mode: CrewMode, addonTabs: readonly string[]): string => OF[mode] ?? (addonTabs.includes(mode) ? mode : "agents");
const NAMES: Partial<Record<CrewMode, string>> = { usage: "AI Usage", recap: "Year Recap", skills: "Skills" };
/** What a page under Agents is called on its tab. */
export const tabName = (mode: string) => NAMES[mode as CrewMode] ?? mode.replace(/(^|-)([a-z])/g, (_m, gap: string, c: string) => `${gap && " "}${c.toUpperCase()}`);
/** Where each core tab opens. */
export const HOME: Record<CoreTab, CrewMode> = { chats: "chat", schedules: "schedules", saved: "saved", updates: "updates", agents: "agents" };
