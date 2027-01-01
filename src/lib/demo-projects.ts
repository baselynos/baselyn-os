// Demo mode — Projects: made-up ventures and clients, their roots and chats (never real names, paths or chats).
// One source: lib/projects.tsx shows them while demo mode is on, lib/demo-api.ts serves them to /os/api/projects*,
// and lib/demo-crew.ts has the chats' messages. Checked by test/demo-guard.test.ts.
import type { BwProject, ProjectChat, ProjectKind, ProjectRoot, ProjectStatus } from "./projects";
import type { SpaceId } from "./spaces";
import { Agent, INSTANCE, STOCK } from "./instance.ts";

const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const demo = (id: string, name: string, kind: ProjectKind, color: string, status: ProjectStatus, n: [number, number, number, number], days: number, space: SpaceId = "work"): BwProject => ({
  id: `demo-${id}`, name, folder: name, kind, path: `/demo/nas/${space === "school" ? "School" : kind === "client" ? "Clients" : "Ventures"}/${name}`, root: "", space, contact: "", color, status, notes: "",
  created: ago(days + 40), updated: ago(days), saved: true, jsonError: null, setUp: true, missing: [], demo: true,
  counts: { assets: n[0], chats: n[1], docs: n[2], web: n[3], last: ago(days) },
});
export const DEMO_PROJECTS: BwProject[] = [
  demo("fieldkit", "Field Kit Supply", "mine", "#feb019", "active", [64, 11, 14, 3], 0.1),
  demo("pocket", "Pocket Class", "mine", "#c97fb0", "paused", [23, 4, 6, 1], 9),
  demo("northwind", "Northwind Coffee", "client", "#5b7bd6", "active", [42, 7, 9, 2], 0.4),
  demo("harbor", "Harbor Dental", "client", "#3fa37a", "active", [18, 3, 5, 1], 2),
  demo(STOCK ? "ridgeline" : "summit", STOCK ? "Ridgeline Roofing" : "Summit Roofing", "client", "#d9734a", "done", [31, 5, 12, 4], 40),
  demo("netcert", "Network Cert Prep", "mine", "#8a7fd6", "active", [6, 2, 9, 0], 1, "school"),
  demo("writing", "Writing 101", "mine", "#46a6b8", "active", [2, 1, 4, 0], 3, "school"),
  demo("garden", "Backyard Garden", "mine", "#3fa37a", "active", [12, 1, 2, 0], 5, "family"),
];
export const DEMO_PROJECT_ROOTS: ProjectRoot[] = [
  { path: "/demo/nas/Ventures", kind: "mine", space: "work", name: "Ventures", online: true }, { path: "/demo/nas/Clients", kind: "client", space: "work", name: "Clients", online: true },
  { path: "/demo/nas/School", kind: "mine", space: "school", name: "School", online: true },
];
// [project, profile, agent, title, days ago, what was said]
const MINE: [string, string, string, string, number, string, string][] = STOCK ? [
  ["northwind", "default", "Mira", "Spring menu launch plan", 0.05, "Plan the spring menu launch — posts, the in-store sign, one email.", "Here's a two-week plan:\n\n1. **Week 1** — Apollo mocks the sign and three posts; you pick one direction.\n2. **Week 2** — the email goes out Tuesday, posts Monday / Wednesday / Friday.\n\nI saved the plan to the project's Docs folder."],
  ["northwind", "apollo", "Apollo", "Label mockups", 1, "Three label directions for the new blend?", "Three directions on the brand's cream and navy: a stamp, a map line, and a big numeral. The map line reads best on the shelf."],
  ["fieldkit", "jade", "Jade", "Competitor scan", 0.2, "Who else sells field kits like ours?", "Four shops come close; none bundle the checklist card. That's the angle — lead with it."],
  ["harbor", "default", "Mira", "Patient reminder emails", 3, "Draft a friendly appointment reminder.", "**Subject:** See you Thursday\n\nA short, warm reminder with the time, the address and one line on what to bring. Ready for your edits."],
] : (() => {
  const p0 = INSTANCE.profiles[0] ?? { id: "default", name: Agent };
  const p1 = INSTANCE.profiles[1], p2 = INSTANCE.profiles[2];
  return [
    ["northwind", p0.id, p0.name, "Spring menu launch plan", 0.05, "Plan the spring menu launch — posts, the in-store sign, one email.", `Here's a two-week plan:\n\n1. **Week 1** — ${p1 ? `${p1.name} mocks` : "Draft"} the sign and three posts; you pick one direction.\n2. **Week 2** — the email goes out Tuesday, posts Monday / Wednesday / Friday.\n\nI saved the plan to the project's Docs folder.`],
    ...(p1 ? [["northwind", p1.id, p1.name, "Label mockups", 1, "Three label directions for the new blend?", "Three directions on the brand's cream and navy: a stamp, a map line, and a big numeral. The map line reads best on the shelf."] as [string, string, string, string, number, string, string]] : []),
    ...(p2 ? [["fieldkit", p2.id, p2.name, "Competitor scan", 0.2, "Who else sells field kits like ours?", "Four shops come close; none bundle the checklist card. That's the angle — lead with it."] as [string, string, string, string, number, string, string]] : []),
    ["harbor", p0.id, p0.name, "Patient reminder emails", 3, "Draft a friendly appointment reminder.", "**Subject:** See you Thursday\n\nA short, warm reminder with the time, the address and one line on what to bring. Ready for your edits."],
  ];
})();
export const DEMO_PROJECT_CHATS: ProjectChat[] = MINE.map(([p, profile, agent, title, d]) => ({
  project: `demo-${p}`, profile, session: `demo-${p}-${profile}`, agent, createdAt: ago(d + 1), briefedAt: ago(d + 1),
  lastTurnAt: ago(d), title, file: `${title}.md`, titled: true, exportedAt: ago(d), exportError: null,
}));
/** The chats as Crew conversations (lib/demo-crew.ts): profile → { id, title, minutes ago, [asked, answered] } */
export const DEMO_PROJECT_CONVOS = MINE.map(([p, profile, , title, d, asked, answered]) => ({ profile, id: `demo-${p}-${profile}`, title, mins: Math.round(d * 1440), asked, answered }));
export const demoProjectsOverview = () => ({
  roots: DEMO_PROJECT_ROOTS, projects: DEMO_PROJECTS, colors: ["#feb019", "#5b7bd6", "#3fa37a", "#c97fb0", "#d9734a", "#8a7fd6", "#46a6b8", "#b8a04a"],
  statuses: ["active", "paused", "done"], layout: ["Assets", "Assets/Images", "Assets/Video", "Assets/Audio", "Assets/Motion", "Assets/Voice", "Assets/YouTube", "Chats", "Docs", "Web", "Files"],
});
